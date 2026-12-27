# Forge Assets migration: design

Approved by the owner on 2026-12-27.

## Intent

All new art and audio is made by the **forge-assets** MCP service. The local Stable
Diffusion container, local LLM use and the AI Providers connector are removed. Every admin
generation tab, mass generation included, works through forge-assets. An admin-only tab
chooses the concept (the rendering style) that this game uses.

The old code is kept in branch `archive/pre-forge-assets` (`bb0c4811`).

**Non-goals:** regenerating existing art or sound; changing how the game draws or plays
assets; replacing world-spec generation.
**Anti-goals:** changing the service's active concept (the library is shared with another
project); a period in which no tab can generate; sending a review the owner did not make.

## Facts the design rests on (checked against the live service)

- MCP over HTTP, stateless: one POST of `tools/call`, no session. The answer is one
  `text/event-stream` message; its text is JSON, or a plain sentence when `isError` is set.
- Generation returns a job id. `job_get` states: queued, running, processing, done, failed, cancelled.
  `job_list` shows each job's request, so a job can be found again by its asset name.
- Files need the same Authorization header. Images: `original.png` (RGB), `final.webp`,
  and `transparent.png` (RGBA) for transparent jobs. Audio: `final.webm` (Opus), `final.m4a`, `original.flac`.
- Moving Opus from webm to ogg without re-encoding made the test clips about 20 ms longer,
  which would put a gap in loops. So `.webm` is stored as it is.
- Sprite sheets: one PNG per action plus Aseprite-array JSON, with a feet pivot.
- Asset names: lower-case letters, digits, single dashes, at most 64 characters.

## Approaches

1. **One asset type at a time, old system deleted last. Chosen.** Something always works, and each step can be undone.
2. Replace everything at once: less temporary code, but a long time without working generation.
3. Forge as one more AI provider: quickest, but keeps the connector the owner wants gone.

## Decisions

- **Address and token** come from `FORGE_ASSETS_URL` and `FORGE_ASSETS_TOKEN` in the backend
  environment. They are never stored in the database, exported, logged or returned by the API.
- **Concept:** game setting `forge_concept` (default `gothic-horror-in-colour`, our own style, chosen by the owner on 2026-12-27), sent on every request. The
  service's own active concept is never relied on.
- **Names** start with `s2-`, because the library is shared.
- **Jobs are stored** in `forge_jobs` before they are sent. After a restart, open jobs carry on;
  a job sent but never recorded is found again by its unique name.
- **Images** are stored as PNG. **Audio** is stored as `.webm`; the existing 7,202 `.ogg` files stay valid.
- **Sprites:** views and animations wait for a person's approval in our admin; that click is
  what gets sent to `sprite_review`. Forge directions map W→`e`, SW→`se`, NW→`ne`, S→`s`, N→`n`,
  because our side rows face screen-left.
- **Style** belongs to the concept. Our prompts then describe only the subject.

## Accepted losses

| Today | After |
|---|---|
| Animated effect sprites | Existing stay. New ones are a still picture moved by game code |
| idle, damage, death | idle is the approved still view. damage and death need a trial of `do-something` |
| World-spec generator on the GPU box | The local generator only. The box's list, edit and delete go |
| Body type found by an LLM | Set by hand |

## Additions to forge-assets (approved by the owner on 2026-12-27)

Requested from the session that maintains the service. Optional arguments; existing callers see no change.

- **Build:** `clientRef` (same ref returns the same job); `prefix`, `limit`, `offset` on lists; `label` on
  `do-something`; actions `idle`, `damage`, `death`; `text_generate` with a JSON schema.
- **Trial first:** quadruped, blob and many-legged bodies; seamless tiles.
- **Not approved:** animated effects.

Where these arrive and work, they replace the matching row under "Accepted losses": idle, damage and
death become real animations, and body types can be found by `text_generate`.

**Approvals:** the owner agreed that our backend may call `sprite_review` when they click Approve. It covers
only the exact version clicked, never automatic or in bulk. `asset_review` is not covered.

Sprite steps add no concept text: the look comes from the source picture, so that picture must be made
with this game's concept.

## Steps

1. Connection, stored jobs, Forge Assets tab.
2. Images: Art, Tiles, Entities, bulk, CLI scripts.
3. Audio: format support, then sounds and music.
4. Sprites: one trial creature first, then the packer, approvals and mass generation.
5. Prompt writing through `expand_prompt`; body type by hand.
6. Removal: AI Providers, `sprite-gen/`, Ollama settings, world-spec box client, database links.
   Back up the provider tables first.

## Open risks

- Quality for quadrupeds, blobs and many-legged creatures is unknown; the step 4 trial decides.
- Sound prompts today name only the source; the old box added the action. Step 3 needs a text per cue.
- Whether the Orange Pi can reach the service is unverified. The board does not need it to run the game.
