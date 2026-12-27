# Game sound

Music, ambience and sound effects are made by **Forge Assets**, the asset service on the
owner's own computer. The backend asks for a sound, waits, checks the file and stores it;
the game only ever plays stored files. All new sounds are realistic recordings; there is
no retro engine any more (sounds already stored keep playing).

## Setup

Set `FORGE_ASSETS_URL` and `FORGE_ASSETS_TOKEN` in the backend's environment. The **Forge
Assets** tab shows whether the service answers. Without it the Audio tab still works for
uploads, volume, binding and the library; only the Generate controls are off.

Writing prompts is separate: it uses the active **text** provider
([ai-providers.md](ai-providers.md)).

## What is asked for

`backend/src/services/forgeSoundPrompt.js` holds all of it.

- **Sound effects.** Every slot has a *cue*, the action it stands for. The slot's prompt
  names only what makes the sound ("a heavy iron mace"); the cue adds the action and the
  length ("one hard impact of … striking a body", 1 s).

  | Kind | Key | Slot → cue |
  |---|---|---|
  | `creature` | entity type name | `nearby` → `idle`, `attack` → `attack`, `hurt` → `hit`, `death` → `death`; bosses also `spawn`, `presence` (a 12 s loop), `phase`, `enrage` |
  | `world_point` | entity type name | `nearby` → `waypoint` |
  | `attack_type` | `melee` / `ranged` / `magic` | `use` → `slash` / `shoot` / `spell`; `hit` → `hit` |
  | `item` | weapon name | as its weapon's attack type |
  | `skill` | skill id | `use` → `slash` for a melee skill, `spell` otherwise; `hit` → `hit` |
  | `aura` | aura name | `apply` → `aura` (`loop` and `pulse` are ambience) |
  | `creature_skill` | skill id | `telegraph` → `telegraph`, `use` → `cast`, `hit` → `hit` |

  A job makes 3 variants unless told otherwise (1-5); the game picks one at random per play.
- **Music.** 120 s with an ending: the game plays a track once, pauses 3-8 s, then picks
  the next. Styles: `battle`, `dungeon`, `medieval_fantasy`, `tavern`,
  `village`; each sets the tempo, the key and a few words.
- **Ambience.** 30 s, looped. Styles: `cave`, `forest`, `night`, `rain`, `village_day`.

**The concept's sound style** is added to all of it: *creature voices* to the sounds a
creature makes itself (hurt, idle, attack, death and the boss slots), *other sounds* to the
remaining effects and ambience, *music* to music. It is edited per concept in the Forge
Assets tab and kept in the game's own settings, because a concept at Forge Assets describes
pictures only. A concept without one gives plain realistic sounds.

The text used is the one typed for this job, else the slot's stored prompt, else (sound
effects only) the subject's own name. Music and ambience with neither text nor style fail
with `no prompt`.

## Files

Forge Assets gives **WebM (Opus)**. OGG, WebM and M4A are accepted for upload.
`backend/src/services/audioInfo.js` checks every file before it is stored (a real sound,
its length, at most 8 MB for music and ambience, 1 MB for effects). A take the service
itself calls bad (silent, distorted) is left out. Files go to MinIO as
`audio/<kind>/<clip-id>.<ogg|webm|m4a>` and are tied to a slot through `audio_clips` and
`audio_bindings`, by the subject's **name**.

## Assigning sounds

The **Audio** sidebar tab (`/game/audio`) is where bindings are made: worlds
(music, ambience), biomes (ambience), and -- for sound effects -- creatures,
world points, attack types, weapons and skills (see the table above).

Its **Subjects** view is a table with **one row per slot** (kind · subject ·
slot · sound · job), 100 rows a page, with Prev/Next and "Page X of Y · N
matching" above and below it. Filters (kept in the URL, so a reload or a
shared link lands on the same view):

- **Kind** -- all, or one subject kind;
- **Sound** -- *Missing* (no clip bound; the default), *Has sound*,
  *Reported missing in game*, *Last job failed*, or *Any*;
- **Search** -- case-insensitive over the subject key and the slot name.

*Reported missing in game* is fed by the game client itself,
`POST /api/audio/misses` -- a slot a player actually hit with nothing bound,
not a guess from the catalog. It covers the **top 500 reported slots** (by
report count, then most recent); a slot reported less often than those does
not match the filter.

Clicking a row -- or its subject name, which is a button for keyboard use --
opens that subject's slot cards beside the table; single-slot Generate,
Upload, Loop, bind-from-library and volume/weight all live there.

## Making sounds

**One slot.** *Generate* on a slot card puts one job in the queue and starts only that one.

**Many.** Tick rows in the slot table. The header checkbox selects **this page**; **Select
all N matching** selects every row the filter matches. The selection survives paging and
filter changes. Choose a **Style** for music or ambience (it goes only to that kind of
slot) and the number of **Variants** for effects, then press **Queue N selected**. A slot
that already has a job waiting or running is left as it is.

**The drain** works in two steps: it writes the missing prompts, then makes the sounds,
music first, then ambience, then effects, one job at a time. The service has one graphics
card and one shared queue, so asking for more at once gains nothing.

- **Busy or away**: the job goes back to the queue and loses no attempt.
- **Away or failing several times in a row**: after `AUDIO_BREAKER_TRIP` the drain stops
  and the panel says why. A job that is simply impossible does not count.
- **Stop** takes effect within seconds. The sound being made carries on at the service
  and is picked up at the next start, not made twice. The same goes for a backend restart.

**Restart recovery.** A job stuck `running` when the process dies (nodemon
restarts the backend on *any* backend file edit, killing a running drain
mid-job) is re-queued automatically the next time a drain starts, with its
spent attempt refunded -- a crash never loses a job. But the drain itself
does not resume on its own: after a restart, press **Start** again.

**The progress panel** appears in the Audio tab whenever there is batch
activity, running or not (so a full queue with nothing draining it stays
visible). It shows overall progress and which group is currently draining,
per-group counts (done/queued/running/failed), the subject/slot currently
generating, how many jobs are waiting out a backoff, and the last
few failures with their error text. **Retry failed** re-queues every slot
whose latest job failed (resetting its attempt count; a slot that has since
succeeded is not regenerated, and a slot's older failed rows are removed); **Clear finished** removes done and failed
jobs and keeps anything still queued; **Discard queued** removes the queued
jobs (the confirm dialog says how many) so they are never generated. Clear
and Discard are refused (409) while a drain is running -- press Stop first. A
group's rows left `running` with no drain running (a backend restart
mid-job) show as **interrupted — press Start**; Start re-queues and runs them.
If a drain ends for any reason other than running out of work or Stop (the
breaker, no setup, a database error), the panel says why.

**Failed slots, by cause** (below the queue controls, shown whenever a slot's
latest job failed) groups those failures by their error text, with ids,
numbers of 4+ digits, uuids, hashes, file paths and quoted subject names
blanked so the same fault on different subjects lands in one group -- but
HTTP status codes are kept, so a `404` and a `503` are separate groups. Each
group shows its count, the service's own error text, up to 12 sample slots
("… and N more"), and **Retry these N**, which re-queues just those slots.
Failures for subjects that no longer exist are left out (they could never
succeed).

A queued job whose world or biome no longer exists by the time it is claimed
fails with `subject no longer exists` without asking the service (and without
counting toward the breaker). A clip is stored and bound in one database
transaction, so **Delete all unbound** running at the same moment can never
remove a clip that is about to be bound.

**Env vars:**
- `AUDIO_JOB_MAX_ATTEMPTS` (default 3): attempts per job before it lands in `failed`.
- `AUDIO_JOB_RETRY_BASE_MS` (default 30000): first wait before a retry; doubles each time.
- `AUDIO_BREAKER_TRIP` (default 3): failures of the service in a row before the drain stops.
- `AUDIO_DRAIN_MAX_WAIT_MS` (default 60000): longest sleep between checks while every job
  waits out a backoff.

## In the game

The authority adds an `sfx` list (at most 64 events,
omitted when empty) to each world frame: `use` (a swing, cast or shot),
`hit` (it landed), `hurt` and `death` (a creature was damaged / killed --
one `death` per kill). Each event carries its attack kind and item or
`skill:<id>`, or the creature type, and a world position. Skills produce the
full chain too: a cast is a `use`; a melee skill or cone is a `hit` per
creature struck, and an area spell is one `hit` at its centre; every damaged
creature that survives is a `hurt` (one it kills is a `death` instead). The client
resolves each event to a lookup chain, most specific first:

- player `use`/`hit`: `skill/<id>/<slot>` or `item/<name>/<slot>`, then
  `attack_type/<kind>/<slot>`;
- creature `use`: `creature/<type>/attack`; creature `hit`:
  `attack_type/melee/hit`;
- `hurt`/`death`: `creature/<type>/hurt|death`.

The first bound slot plays; if none is bound, the first key is reported
(it then matches the Audio tab's **Reported missing in game** filter). Playback is positional (pan + distance falloff; events
beyond 1600 px are not played) and capped: at most 12 SFX voices, the same
clip at most 3 times per 100 ms, and when full your own actions win over the
nearest combat, which wins over ambient `nearby` sounds. Creature `nearby`
sounds play every 4-10 s while you are within 8 tiles (at most 4 at once).
A world point's `nearby` sound plays on the same cadence unless the admin
marks a clip **Loop**: on that slot card, tick the **Loop** checkbox before
**Upload a sound** (.ogg, .webm or .m4a), or toggle **Loop** on a bound clip's row (only world point
`nearby` clips offer it; generated clips start unticked, because a looped
chime is worse than the cadence). When any clip bound to the point is
marked Loop, one of the looping clips plays continuously while you are
within 8 tiles and fades out when you leave; if a fight fills the voice cap
it can bump the loop, which then fades out quickly rather than cutting off.
The Settings **SFX** slider scales all of it.

**Editors.** The entity-type editor shows a **Sounds** section for creatures
and world points (same slot cards as the Audio tab).

## Library

The **Library** tab (`/game/audio` → Library) lists every stored clip,
independent of any subject -- filterable by kind and by **Unbound only**.
Deleting a clip here removes the stored object from MinIO as well as its
`audio_clips` row, cascading to every binding that pointed at it (the
confirm dialog says how many). **Delete all unbound** removes every
currently-unbound clip matching the kind filter, not just the current page.
Each slot card also has a **+ From library** picker to bind an existing clip
to another subject/slot without generating or uploading a new one.

## World and biome editors

The world editor (Maps admin, per-world card) and the biome editor (Biomes
admin, per-biome card, once the biome has been saved) each embed a **Sounds**
section -- the same slot cards as the Audio tab's Subjects view, scoped to
that one world or biome -- so bindings can be made right where the subject is
already being edited instead of navigating to the Audio tab. It shares the
same registry and bindings queries as the Audio tab and renders even with no
Forge Assets set up (Upload still works).

## Export and seed

Same problem as the image side (SOMET-572/573): a generated clip lives in two
places git cannot see -- MinIO holds the bytes, `audio_clips` holds a
job-scoped `storage_key` pointing at them, and `audio_bindings` points a
subject at a clip id. `make audio-export` / `make audio-seed` move both into
the repo and back:

```
make audio-export                        every kind -> backend/seeds/audio/
make audio-export KIND=music,ambience     some kinds
make audio-export ONLY=Vale,Forest        some subjects' bound clips
make audio-seed                           committed clips -> MinIO + bindings
make audio-seed KIND=sfx FORCE=1          overwrite clips this machine already has
```

`KIND` is any of `music`, `ambience`, `sfx`; `ONLY` is a comma-separated list
of subject names (world/biome names, not slots). Only clips with at least one
binding are exported -- an unbound clip stays library-only.

Export writes `backend/seeds/audio/{music,ambience,sfx}/<label>-<id8>.<ogg|webm|m4a>`
plus `clips.json` and `bindings.json` at `backend/seeds/audio/`. A `KIND`- or
`ONLY`-scoped export merges into the existing manifests rather than
truncating them -- it has only seen the kinds/subjects it queried, so
entries outside that scope are left as they were.

Seed reads those manifests and `backend/seeds/sync/audio.json` (what the
Seed/Export tab commits), so a clip, binding or prompt named in either is
seeded; the sync file wins for one in both. A run scoped by `KIND` or `ONLY`
adds no prompt slot that only the sync file names. It also counts sound files that
neither names (`N files not listed`), which it cannot seed.

Clip ids are preserved across an export/seed round trip, so re-seeding an
already-present clip is a no-op (`FORCE=1` re-uploads it and overwrites the
row). A binding whose world or biome no longer exists in this database is
reported and skipped rather than failing the whole seed. The exported files
are ordinary git content under `backend/seeds/audio/` -- nothing commits them
automatically; that's a normal `git add`.

Seeding **adds** bindings next to any that already exist on the same slot; it
does not replace them. On a machine whose slot already has a different clip
bound, music rotation and the ambience weighted pick then include both the
existing clip and the seeded one -- unbind whichever you don't want. On the
machine that did the export, the ids match, so nothing is doubled there.

The size export prints for each kind is the bytes written by that run (every file it
wrote, changed or not) -- not a diff against what git already has.

## Limitations

- **Renaming a world, biome, creature, world point or weapon orphans its
  sounds** (skills are keyed by id and are not affected). Bindings, missing-sound
  rows and queued jobs are keyed by the subject's NAME, so after a rename they
  stay on the old name: the renamed subject plays nothing, and its queued jobs
  fail with `subject no longer exists`. Re-bind (or re-queue) under the new
  name after a rename; carrying them across automatically is a planned
  follow-up.
