// backend/src/routes/questsRoutes.js
//
// Every character-scoped route is behind requireAuth and resolves the character
// through ownedCharacter(req.user.id, ...): a character id from the path or body
// is only ever honoured when it belongs to the signed-in account. Before this,
// anyone (signed in or not) could start, complete and pay out quests for any
// character id.
//
// There is deliberately no progress route. Progress is earned by the game
// (questsService.incrementQuestProgress, called server-side); a client-writable
// counter let a player set it to the target and claim the reward.
const express = require('express');
const { requireAuth } = require('../auth/middleware.js');
const { ownedCharacter } = require('../services/characters.js');
const {
  QuestError,
  listAllQuests,
  getCharacterQuests,
  startQuest,
  completeQuest,
  abandonQuest,
  clearRewardPending,
  findQuest,
  oweRewardAgain,
} = require('../services/questsService.js');
const { routeToTargets, routeToHunt, questTarget } = require('../services/questRoute.js');
const { spireProgress } = require('../services/spireProgress.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GIVER_REQUIRED = 'Walk up to a quest giver (the "!" and "?" marks) to take or hand in a quest.';

function sendError(res, err, what) {
  if (err instanceof QuestError) {
    return res.status(err.status).json({ ok: false, error: err.message });
  }
  console.error(`quests: ${what} failed:`, err);
  return res.status(500).json({ ok: false, error: `failed to ${what}` });
}

// `dropRewardItem(userId, itemName)` -> Promise<boolean>: puts the reward item
// at the live player's feet. Defaults to "cannot", which leaves the item owed
// (character_quests.reward_item_pending) for delivery at the next join, so a
// router built without an authority (every test) never loses an item.
function createQuestsRouter(pool, { dropRewardItem = async () => false, onLegacyChosen = () => false, onQuestCompleted = () => false, nearQuestGiver = () => null } = {}) {
  const router = express.Router();
  const guard = requireAuth(pool);

  // 403 for both "not yours" and "does not exist": a 404 for the second would
  // make this an oracle for which character ids are real (same as /api/progression).
  async function characterOr403(req, res, raw) {
    const character = await ownedCharacter(pool, req.user.id, raw);
    if (!character) {
      res.status(403).json({ ok: false, error: 'forbidden' });
      return null;
    }
    return character;
  }

  // GET /api/quests - the authored catalog (static, identical for everyone)
  router.get('/', async (req, res) => {
    try {
      const quests = await listAllQuests(pool);
      res.json({ ok: true, quests });
    } catch (err) {
      sendError(res, err, 'list quests');
    }
  });

  // GET /api/quests/route?characterId=&questKey=&worldId=&x=&y=
  // Where the tracker should point, as a distance across the whole world graph
  // (see services/questRoute.js). Position and world come from the client: the
  // answer is only a navigation hint, and nothing is granted by it.
  router.get('/route', guard, async (req, res) => {
    try {
      const character = await characterOr403(req, res, req.query.characterId);
      if (!character) return;
      const x = Number(req.query.x), y = Number(req.query.y);
      const worldId = String(req.query.worldId || '');
      if (!UUID.test(worldId) || !Number.isFinite(x) || !Number.isFinite(y)) {
        return res.status(400).json({ ok: false, error: 'worldId, x and y are required' });
      }
      const quest = await findQuest(pool, req.query.questKey);
      const cqRes = await pool.query(
        'SELECT status, progress_count FROM character_quests WHERE character_id = $1 AND quest_id = $2',
        [character.id, quest.id],
      );
      const target = questTarget(quest, cqRes.rows[0] || null);
      if (target.mode === 'done') {
        return res.json({ ok: true, found: false, mode: target.mode });
      }
      // hunt / climb: where the targets ARE (creature clusters, bosses, the next
      // Spire floor); everything else points at a quest giver or node village.
      const route = (target.mode === 'hunt' || target.mode === 'climb' || target.mode === 'travel')
        ? await routeToHunt(pool, { worldId, x, y }, target)
        : await routeToTargets(pool, { worldId, x, y }, target);
      res.json({ ok: true, mode: target.mode, ...route });
    } catch (err) {
      sendError(res, err, 'route to quest');
    }
  });

  // GET /api/quests/character/:characterId - Character quest state & legacy choice
  router.get('/character/:characterId', guard, async (req, res) => {
    try {
      const character = await characterOr403(req, res, req.params.characterId);
      if (!character) return;
      const data = await getCharacterQuests(pool, character.id);
      // Spire progress rides along for the quest log; a failure here must not
      // take the quest list down with it.
      let spire = null;
      try { spire = await spireProgress(pool, character.id); } catch (e) { console.error('quests: spire progress failed:', e.message); }
      res.json({ ok: true, ...data, spire });
    } catch (err) {
      sendError(res, err, 'load character quests');
    }
  });

  // POST /api/quests/start - Start quest
  router.post('/start', guard, async (req, res) => {
    try {
      const { characterId, questKey, questId } = req.body || {};
      const character = await characterOr403(req, res, characterId);
      if (!character) return;
      // A connected player must be at a quest giver (null = not in a world: not judged).
      if (nearQuestGiver(req.user.id, character.id) === false) {
        return res.status(403).json({ ok: false, error: GIVER_REQUIRED });
      }
      const questState = await startQuest(pool, character.id, questKey || questId);
      res.json({ ok: true, questState });
    } catch (err) {
      sendError(res, err, 'start quest');
    }
  });

  // POST /api/quests/complete - Complete quest & optionally record Act IV legacy choice
  router.post('/complete', guard, async (req, res) => {
    try {
      const { characterId, questKey, questId, legacyChoice, choiceKey } = req.body || {};
      const character = await characterOr403(req, res, characterId);
      if (!character) return;
      if (nearQuestGiver(req.user.id, character.id) === false) {
        return res.status(403).json({ ok: false, error: GIVER_REQUIRED });
      }
      const result = await completeQuest(pool, character.id, questKey || questId, legacyChoice, choiceKey);
      // Item reward: drop it now if the player is in a world; either way it is
      // owed until the drop succeeds (see migration 1714440832000).
      let itemDelivered = false;
      if (result.completed && result.rewards && result.rewards.item) {
        // CLAIM before dropping: clearing the pending flag is the claim (one atomic UPDATE), so a join that
        // is delivering owed rewards at the same moment cannot drop the same item a second time. A drop that
        // fails hands the claim back.
        let claimed = false;
        try {
          claimed = await clearRewardPending(pool, character.id, result.quest.id);
          if (claimed) itemDelivered = await dropRewardItem(req.user.id, result.rewards.item, character.id);
        } catch (e) {
          console.error('quests: reward item delivery failed (kept pending):', e);
          itemDelivered = false;
        }
        if (claimed && !itemDelivered) {
          await oweRewardAgain(pool, character.id, result.quest.id)
            .catch((e) => console.error('quests: could not mark the reward as owed again:', e));
        }
      }
      // The kill path reads the legacy off the live player, so tell it now.
      if (result.completed && result.legacyChoice) onLegacyChosen(req.user.id, result.legacyChoice, character.id);
      // Gems gated on this quest open for the live player at once.
      if (result.completed && result.quest) {
        onQuestCompleted(req.user.id, result.quest.key, {
          characterId: character.id,
          repeatKind: result.quest.repeat_kind || 'none',
          newLevel: result.rewards ? result.rewards.newLevel : null,
          reputation: !!(result.rewards && result.rewards.reputation),
        });
      }
      res.json({ ok: true, ...result, itemDelivered });
    } catch (err) {
      sendError(res, err, 'complete quest');
    }
  });

  // POST /api/quests/abandon - drop an active quest (progress is lost)
  router.post('/abandon', guard, async (req, res) => {
    try {
      const { characterId, questKey, questId } = req.body || {};
      const character = await characterOr403(req, res, characterId);
      if (!character) return;
      await abandonQuest(pool, character.id, questKey || questId);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 'abandon quest');
    }
  });

  return router;
}

module.exports = { createQuestsRouter };
