// Works through effect_sprite_jobs one row at a time: writes the prompt when that was asked for,
// has forge-assets draw the picture, and keeps it as a one-frame strip for the admin to approve.
const crypto = require('node:crypto');
const jobs = require('./effectSpriteJobs.js');
const { effectArgs, toEffectStrip } = require('./effectPicture.js');
const { ForgeError } = require('./forgeClient.js');
const { ForgeJobError } = require('./forgeJobs.js');
const spritePrompts = require('./spritePrompts.js');
const subjectDescriber = require('./subjectDescriber.js');

const RETRY_MS = 60000;

// The service is away, or has not come to this picture yet. The row waits; it has not failed.
const isWaiting = (err) => (err instanceof ForgeError && err.code !== 'tool_error')
  || (err instanceof ForgeJobError && ['still_busy', 'stopped', 'still_sending'].includes(err.code));

function createEffectDispatcher({ db, images, store, prompts = spritePrompts, describer = subjectDescriber, retryMs = RETRY_MS }) {
  let running = false;
  let currentId = null;
  let retry = null;

  async function writePrompt(job) {
    try {
      const { text } = await prompts.regeneratePrompt(db, job.subject_kind, job.subject_name, { describer });
      await jobs.promptWritten(db, job.id, text);
    } catch (err) {
      await jobs.promptFailed(db, job.id, err.code === '23505' ? 'prompt changed concurrently — queue again' : err.message);
    }
  }

  async function draw(row) {
    const { image_key: picture } = await images().make({
      purpose: 'effect', ref: String(row.id), label: `effect ${row.subject_name}`, args: effectArgs(row),
    });
    const { png, atlas } = await toEffectStrip(await store.readObject(picture), row);
    const imageKey = `vfx/${crypto.randomUUID()}.png`;
    await store.putObject(imageKey, png, 'image/png');
    await jobs.markDone(db, row.id, { imageKey, atlas });
  }

  async function drain() {
    for (;;) {
      const unwritten = await jobs.nextPromptJob(db);
      const row = unwritten || await jobs.claimNext(db);
      if (!row) return;
      currentId = row.id;
      if (unwritten) {
        await writePrompt(row);
        continue;
      }
      try {
        await draw(row);
      } catch (err) {
        if (isWaiting(err)) {
          await jobs.requeue(db, row.id);
          clearTimeout(retry);
          retry = setTimeout(() => { kick().catch((e) => console.error('effects: retry failed:', e.message)); }, retryMs);
          retry.unref();
          return;
        }
        await jobs.fail(db, row.id, err.message);
      }
    }
  }

  async function kick() {
    if (running) return;
    running = true;
    try {
      await drain();
    } finally {
      currentId = null;
      running = false;
    }
  }

  // Boot only: rows a stopped process left running go back to the queue, and the same
  // forge-assets job is picked up again. Another live process's row must not be taken.
  async function resumeInterrupted() {
    const { rowCount } = await db.query("UPDATE effect_sprite_jobs SET status = 'queued', updated_at = now() WHERE status = 'running'");
    return rowCount;
  }

  return { kick, resumeInterrupted, status: () => ({ running, currentId }) };
}

module.exports = { createEffectDispatcher };
