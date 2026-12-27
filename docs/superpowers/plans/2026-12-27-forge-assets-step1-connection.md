# Forge Assets step 1: connection, stored jobs, admin tab. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** The backend can talk to forge-assets, survive a restart mid-job, and an admin can choose the concept.

**Architecture:** `forgeClient.js` speaks MCP over HTTP. `forgeJobs.js` stores each job and moves open ones
forward on a timer. `forgeRoutes.js` serves the admin tab. No existing generation path changes in this step.

**Tech stack:** Node CommonJS, pg, Express; React 19, TanStack Query, styled-components.

**Spec:** docs/superpowers/specs/2026-12-27-forge-assets-migration-design.md

## Global constraints

- Token never appears in a response, log line, error or database row.
- Every request that generates carries an explicit `concept`.
- Asset names match `^[a-z0-9]+(?:-[a-z0-9]+)*$`, at most 64 characters, and start with `s2-`.
- Every route is behind `requireAdmin`.

## Review focus

- Service unreachable or token wrong: the tab says so in words; it never signs the admin out (no 401 passed on).
- Backend restarted between sending a job and recording its id: the job is found by name, not sent twice.
- The chosen concept is deleted in forge: the tab warns, and a new job fails before it is sent.
- A download link pointing at another host: refused, token not sent.
- Double click on "Make a test picture": one open test job at a time.

### Task 1: Client
**Files:** create `backend/src/services/forgeClient.js`; test `backend/tests/forge_client.test.js`
**Produces:** `createForgeClient({url, token, fetchImpl}) -> {configured, call(tool, args), download(path)}`;
`ForgeError` with `code` in `not_configured | unreachable | unauthorized | bad_response | tool_error`; `fromEnv(env)`.
- [ ] Failing tests: SSE and plain JSON answers; `isError` becomes `tool_error` with the service's sentence; 401;
  network failure; token absent from every error; download refuses another origin and paths outside `/files/` and `/sprites/`.
- [ ] Implement, run, commit.

### Task 2: Stored jobs and concept setting
**Files:** create migration `1714440899940_forge_jobs.js`, `backend/src/services/forgeJobs.js`; modify `gameSettings.js`;
test `backend/tests/forge_jobs_db.test.js`, `gameSettings.test.js`
**Produces:** `createForgeJobs({pool, client}) -> {submit({tool, purpose, label, args, ref, userId}), refreshOpen(), get(id), list(limit), cancel(id), start(), stop()}`.
Row states: `sending` plus the service's six.
- [ ] Failing tests: concept and `s2-` name added; restart recovery by name; not found becomes `failed`;
  service down leaves the row open; second open job for the same purpose and ref is refused; cancel.
- [ ] Implement, run, commit.

### Task 3: Routes
**Files:** create `backend/src/api/forgeRoutes.js`; modify `backend/src/index.js`, compose, `.env.example`; test `backend/tests/forge_routes_db.test.js`
**Produces:** under `/api/admin/forge`: `GET /status`, `GET /concepts`, `GET /concepts/:id`, `POST /concepts`,
`PATCH /concepts/:id`, `PUT /concept`, `GET /jobs`, `POST /jobs/test`, `POST /jobs/:id/cancel`, `GET /jobs/:id/preview`.
- [ ] Failing tests: player 403, visitor 401; unknown concept refused; preset edit refused; service 401 answered as 502.
- [ ] Implement, run, commit.

### Task 4: Tab
**Files:** create `ForgeAssetsAdmin.jsx`, `useForgeAssets.js`, `forgeAssetsModel.js` and its test; modify `App.jsx`, `navSections.js`
- [ ] Model tests, page, nav test, `vitest run`, `vite build`.
- [ ] Browser check on a private stack: choose a concept, make a test picture, see it, restart mid-job.
