.PHONY: git-helper git-helper-stop git-helper-status tunnel-helper tunnel-helper-stop tunnel-helper-status tunnel-helper-ensure pi-helper pi-helper-stop pi-helper-status seed-sync-status seed-sync-export seed-sync-seed up down build logs restart rebuild clean nuke shell-backend shell-frontend db-shell \
        engine-build engine-test engine-up engine-down engine-logs engine-shell engine-rebuild \
        redis-shell admin-password admin-password-rotate seed-catalogs seed-map seed-passive-tree \
        seed-quests seed-all seed \
        art-export art-seed audio-export audio-seed tiles-generate tiles-export tiles-seamless tiles-seed \
        entities-generate entities-export entities-cutout entities-seed \
        entities-restyle-prompts art-describe audio-describe seed-structures \
        clear-maps list-maps list-specs reseed-map dev dev-stop dev-status \
        db-backup db-restore \
        migrate-up migrate-status migrate-repair tunnel tunnel-stop tunnel-cf tunnel-cf-stop tunnel-prod tunnel-prod-stop verify-routing \
        pi-keygen pi-provision pi-deploy pi-up pi-down pi-restart pi-logs pi-status \
        pi-migrate-up pi-migrate-status pi-seed-catalogs pi-seed-map pi-reseed-map \
        pi-shell pi-db-shell pi-tunnel-url pi-tunnel-start pi-tunnel-stop pi-hook-secret pi-hook-register \
        pi-publish-url pi-reconcile pi-watch-install pi-watch-uninstall pi-reset \
        pi-backup pi-backup-status pi-restore pi-backup-install pi-backup-uninstall

COMPOSE_FILE = compose/develop/docker-compose.yml
COMPOSE = docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE)

# --- Map specs -------------------------------------------------------------
# SPEC= for seed-map/reseed-map is a FILENAME STEM under backend/seeds/maps,
# not the `name` field inside the JSON (those differ), so the list is derived
# from the filenames here rather than by parsing the specs.
#
# Read on the HOST, on purpose. `make list-maps` already prints the same list
# but only via `docker compose exec backend`, so the one moment you most need
# it -- a bare `make seed-map` that just told you SPEC is required, quite
# possibly before the stack is even up -- was the one moment it could not
# answer. Guarding and listing here costs no container.
MAPS_DIR = backend/seeds/maps
SPECS = $(patsubst %.map.json,%,$(notdir $(wildcard $(MAPS_DIR)/*.map.json)))

SHOW_SPECS = echo "available specs ($(MAPS_DIR)/*.map.json):"; \
	     for s in $(SPECS); do echo "  $$s"; done; \
	     [ -n "$(SPECS)" ] || echo "  (none found -- is $(MAPS_DIR) present?)";

# Canned recipe: reject a missing or misspelled SPEC before shelling into the
# container, and always say what the valid answers are.
define require-spec
@[ -n "$(SPEC)" ] || { echo "usage: make $@ SPEC=<name>"; $(SHOW_SPECS) exit 1; }
@[ -f "$(MAPS_DIR)/$(SPEC).map.json" ] || { echo "no such spec: $(SPEC)  ($(MAPS_DIR)/$(SPEC).map.json not found)"; $(SHOW_SPECS) exit 1; }
endef

up:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) up -d
	@echo
	@echo "Containers are up, but the app is NOT serving yet -- run 'make dev'."

# The frontend/backend/engine images all end in `CMD ["tail","-f","/dev/null"]`
# (compose/develop/*.Dockerfile), so `make up` gives you idle containers with the
# source bind-mounted and nothing listening on :15173 or :13101. That is
# deliberate -- it lets you restart a dev server without bouncing the
# container -- but the "now start the servers" half was never written down or
# scripted, so it was done by hand and silently lost on every `make up`,
# `make restart` and `make rebuild`. These three targets are that half.
dev:
	@echo "==> syncing dependencies (self-heals a stale node_modules volume)"
	$(COMPOSE) exec -T backend npm install --no-audit --no-fund
	$(COMPOSE) exec -T frontend npm install --no-audit --no-fund
	@echo "==> starting dev servers"
	@$(MAKE) --no-print-directory dev-stop
	@$(MAKE) --no-print-directory tunnel-helper-ensure
	$(COMPOSE) exec -d backend npm run dev
	$(COMPOSE) exec -d frontend npm run dev -- --host 0.0.0.0 --port 5173
	@echo
	@echo "frontend: http://localhost:15173    backend: http://localhost:13101"
	@echo "check with 'make dev-status', follow output with 'make logs'."

# `npm install` above is not busywork. Both services mount an ANONYMOUS volume
# over /app/node_modules (compose/develop/docker-compose.yml) purely to stop the host
# checkout's node_modules from shadowing the image's. An anonymous volume is
# populated once, when it is first created, and then survives `docker compose
# build` and `up` untouched -- so adding a dependency to package.json and
# rebuilding leaves the container running against the OLD tree. That is not
# hypothetical: react-cytoscapejs, cytoscape and cytoscape-edgehandles were
# all declared in frontend/package.json and all missing from the volume,
# which fails at import time as a blank World Map tab rather than anything
# that names a missing package.

dev-stop:
	-@$(COMPOSE) exec -T backend pkill -f "nodemon src/index.js"
	-@$(COMPOSE) exec -T frontend pkill -f "vite"

# Reports what is actually LISTENING, not what make thinks it started: an
# `exec -d` that dies a second later still exits 0, so a started-successfully
# message from `make dev` proves nothing on its own.
dev-status:
	@printf 'backend  :13101  '; c=$$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://localhost:13101/api/health 2>/dev/null); [ "$$c" = "000" ] && echo "DOWN (nothing listening)" || echo "HTTP $$c"
	@printf 'frontend :15173  '; c=$$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://localhost:15173/ 2>/dev/null); [ "$$c" = "000" ] && echo "DOWN (nothing listening)" || echo "HTTP $$c"

# --- Public tunnels ---------------------------------------------------------
# Tunnels are SAME-ORIGIN. The client calls relative /api and /authority, which
# vite (dev) or Caddy (built `web`) proxies to the backend with Host preserved,
# so a tunnel is just an agent pointed at a service. Starting or stopping one
# never touches the frontend container, local dev (:15173) or another tunnel.
# vite's allowedHosts already covers *.trycloudflare.com and NGROK_DOMAIN
# (frontend/vite.config.js), so no per-tunnel environment is needed.
#
# The ngrok domain lives permanently in .env; reading it here is only for the
# readable pre-check and the printed address.
NGROK_DOMAIN := $(shell sed -n 's/^NGROK_DOMAIN=//p' .env 2>/dev/null | tail -1)

tunnel:
	@curl -sf --max-time 5 http://localhost:15173/ >/dev/null || { echo "vite is not running -- make up && make dev first"; exit 1; }
	@[ -n "$(NGROK_DOMAIN)" ] || { echo "NGROK_DOMAIN is not set in .env -- add your reserved ngrok domain first."; exit 1; }
	@grep -qE '^NGROK_AUTHTOKEN=.+' .env || { echo "NGROK_AUTHTOKEN is not set in .env -- get one from dashboard.ngrok.com."; exit 1; }
	$(COMPOSE) --profile tunnel up -d --no-deps ngrok
	@echo
	@echo "public URL: https://$(NGROK_DOMAIN)"
	@echo "  * OPEN TO ANYONE who has it -- registration and the admin panel included."
	@echo "  * free tier shows a warning page on first load; click 'Visit Site' once."
	@echo "  * request inspector: http://localhost:14040"
	@echo "  * close it again with 'make tunnel-stop'."

# Takes the agent offline. Local dev is untouched.
tunnel-stop:
	@$(COMPOSE) --profile tunnel rm -sf ngrok

# ngrok in front of the BUILT frontend (`web`) instead of vite. Same reserved domain as `tunnel`,
# so only one of the two can be online at a time (free tier: one agent per account).
tunnel-prod:
	@curl -sf --max-time 5 http://localhost:13101/api/health >/dev/null || { echo "backend is not running -- make up first"; exit 1; }
	@[ -n "$(NGROK_DOMAIN)" ] || { echo "NGROK_DOMAIN is not set in .env -- add your reserved ngrok domain first."; exit 1; }
	@grep -qE '^NGROK_AUTHTOKEN=.+' .env || { echo "NGROK_AUTHTOKEN is not set in .env -- get one from dashboard.ngrok.com."; exit 1; }
	@echo "==> building the production frontend"
	$(COMPOSE) --profile tunnel-prod up -d --build --no-deps web
	$(COMPOSE) --profile tunnel-prod up -d --no-deps ngrok-prod
	@echo
	@echo "public URL: https://$(NGROK_DOMAIN)"
	@echo "  * OPEN TO ANYONE who has it -- registration and the admin panel included."
	@echo "  * request inspector: http://localhost:14041"
	@echo "  * close it again with 'make tunnel-prod-stop'."

tunnel-prod-stop:
	@$(COMPOSE) --profile tunnel-prod rm -sf ngrok-prod

# Cloudflare quick tunnel: no account, no domain. The address is random and changes on every
# start, so it is read from cloudflared's log. Nothing else is recreated: vite allows the
# whole trycloudflare.com suffix and the client is same-origin.
tunnel-cf:
	@curl -sf --max-time 5 http://localhost:15173/ >/dev/null || { echo "vite is not running -- make up && make dev first"; exit 1; }
	@echo "==> starting the Cloudflare tunnel"
	$(COMPOSE) --profile tunnel-cf up -d --no-deps --force-recreate cloudflared
	@url=""; for i in $$(seq 1 40); do \
	  url=$$($(COMPOSE) --profile tunnel-cf logs --no-log-prefix cloudflared 2>&1 | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1); \
	  [ -n "$$url" ] && break; sleep 1; done; \
	[ -n "$$url" ] || { echo "no trycloudflare address after 40 s -- see: $(COMPOSE) --profile tunnel-cf logs cloudflared"; exit 1; }; \
	echo && echo "public URL: $$url" && \
	echo "  * OPEN TO ANYONE who has it -- registration and the admin panel included." && \
	echo "  * the address changes every time; close it with 'make tunnel-cf-stop'."

tunnel-cf-stop:
	@$(COMPOSE) --profile tunnel-cf rm -sf cloudflared

# Same Cloudflare quick tunnel, but in front of the BUILT frontend instead of vite's dev server
# (hundreds of unbundled modules -> a very slow first load). Uses this stack's own backend, so
# accounts, characters and art are unchanged. The bundle is same-origin, so the changing
# trycloudflare address needs no rebuild. Rebuilds the bundle on every run (cached when the
# frontend did not change). Needs the dev backend running: `make up && make dev` first.
tunnel-cf-prod:
	@curl -sf --max-time 5 http://localhost:13101/api/health >/dev/null || { echo "backend is not running -- make up first"; exit 1; }
	@echo "==> building the production frontend"
	$(COMPOSE) --profile tunnel-cf-prod up -d --build --no-deps --force-recreate web
	@echo "==> starting the Cloudflare tunnel"
	$(COMPOSE) --profile tunnel-cf-prod up -d --no-deps --force-recreate cloudflared-prod
	@url=""; for i in $$(seq 1 40); do \
	  url=$$($(COMPOSE) --profile tunnel-cf-prod logs --no-log-prefix cloudflared-prod 2>&1 | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1); \
	  [ -n "$$url" ] && break; sleep 1; done; \
	[ -n "$$url" ] || { echo "no trycloudflare address after 40 s -- see: $(COMPOSE) --profile tunnel-cf-prod logs cloudflared-prod"; exit 1; }; \
	echo && echo "public URL: $$url" && \
	echo "  * OPEN TO ANYONE who has it -- registration and the admin panel included." && \
	echo "  * the address changes every time; close it with 'make tunnel-cf-prod-stop'." && \
	echo "  * local check: http://localhost:18081"

tunnel-cf-prod-stop:
	@$(COMPOSE) --profile tunnel-cf-prod rm -sf cloudflared-prod web

down:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) down --remove-orphans

build:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) build

logs:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) logs -f

restart:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) down && docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) up -d

rebuild:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) down
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) build
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) up -d

clean:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) down --rmi all --remove-orphans

# Destructive: also deletes the named volumes (postgres_data, redis_data,
# minio_data, sprite-models) -- the local Postgres DB (maps/entities/users/
# inventory) and every MinIO-stored sprite/tile. `clean` above deliberately
# does NOT do this (F-042/SOMET-222): a developer running `make clean`
# expecting the same kind of tidy-up as `down`/`restart`/`rebuild` (none of
# which touch volumes) should not silently lose all local game state. Use
# this only when you actually want to wipe local data and start over.
nuke:
	@echo "This deletes ALL local data: Postgres DB, MinIO sprites/tiles, sprite-gen model cache."
	@read -p "Type 'yes' to confirm: " confirm && [ "$$confirm" = "yes" ] || (echo "Aborted."; exit 1)
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) down -v --rmi all --remove-orphans

shell-backend:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) exec backend sh

shell-frontend:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) exec frontend sh

db-shell:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) exec db psql -U user -d game_db

redis-shell:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) exec redis redis-cli

# --- Dev database backup / restore ------------------------------------------
# pg_dump runs inside the db container, so its version always matches the server.
# The dump goes to a .part file first: a failed run never leaves a file that looks usable.
# backups/ is gitignored (the dumps hold accounts and password hashes).
db-backup:
	@mkdir -p backups
	@out="backups/game_db-$$(date +%Y%m%d-%H%M%S).dump"; \
	$(COMPOSE) exec -T db pg_dump -U user -d game_db -Fc > "$$out.part" \
	  || { rm -f "$$out.part"; echo "backup failed (is the db container running?)" >&2; exit 1; }; \
	mv "$$out.part" "$$out" && echo "wrote $$out"

# Replaces the dev database with a db-backup file. Restores into a scratch database first and
# swaps it in only when that succeeded, so a bad file leaves the current data alone.
db-restore:
	@[ -n "$(FILE)" ] || { echo "usage: make db-restore FILE=backups/<name>.dump"; ls backups/*.dump 2>/dev/null; exit 1; }
	@[ -s "$(FILE)" ] || { echo "no such backup (or it is empty): $(FILE)"; exit 1; }
	@echo "This REPLACES the dev database game_db with $(FILE). Everything in it now is lost."
	@printf "Type 'yes' to confirm: "; read confirm; [ "$$confirm" = "yes" ] || { echo "Aborted."; exit 1; }
	$(COMPOSE) exec -T db dropdb -U user --if-exists --force game_db_restore
	$(COMPOSE) exec -T db createdb -U user game_db_restore
	$(COMPOSE) exec -T db pg_restore -U user -d game_db_restore --exit-on-error < "$(FILE)"
	$(COMPOSE) exec -T db dropdb -U user --force game_db
	$(COMPOSE) exec -T db psql -U user -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE game_db_restore RENAME TO game_db"
	@echo "restored. Restart the backend (it still holds the old world state and connections)."

# --- Engine ----------------------------------------------------------------

engine-build:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) build game-engine

engine-test:
	cd engine && go test ./...

engine-up:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) up -d redis db game-engine

engine-down:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) stop game-engine

engine-rebuild:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) build game-engine
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) up -d game-engine

engine-logs:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) logs -f game-engine

engine-shell:
	docker compose --project-directory . --env-file .env -f $(COMPOSE_FILE) exec game-engine sh

# --- Admin -----------------------------------------------------------------
# Runs scripts inside the running backend container.

# `npm run migrate:up` without having to shell in first. Same reason the seed
# targets exist: the command only works from /app inside the backend container
# (that is where node_modules, the migrations directory and DATABASE_URL all
# line up), so running it from the host checkout fails in a way that looks like
# a broken migration rather than a wrong working directory.
#
# Note the dev server also applies migrations on start, so a `make dev` can get
# there first and this prints "No migrations to run!" even though the migration
# is new -- check the pgmigrations ledger, not this output, before concluding a
# migration did not run.
migrate-up:
	$(COMPOSE) exec -T backend npm run migrate:up

# What has actually run, newest first. `migrate-up` reports nothing useful once
# a migration has been applied, and the usual confusion ("Not run migration X
# is preceding Y") is an ORDERING complaint about rows in here, not a missing
# file -- read the ledger before reaching for migrate-repair.
migrate-status:
	$(COMPOSE) exec -T db psql -U user -d game_db \
	  -c "SELECT name, run_on FROM pgmigrations ORDER BY id DESC LIMIT 20;"

# The supported fix for that ordering complaint. Never pass --no-check-order to
# node-pg-migrate instead: that silences the check rather than repairing the
# ledger it is complaining about.
migrate-repair:
	$(COMPOSE) exec -T backend node scripts/repair-migration-order.js

admin-password:
	$(COMPOSE) exec -T backend node scripts/set-admin-password.js

admin-password-rotate:
	$(COMPOSE) exec -T backend node scripts/set-admin-password.js --rotate

seed-catalogs:
	$(COMPOSE) exec -T backend node scripts/seed-catalogs.js

# SOMET-773 ruins for every eligible world (idempotent). DRY=1 rolls back;
# WORLD="<name>" limits it; REGEN=1 re-rolls auto ruins; INVALIDATE=1 clears every
# eligible world's chunk cache (run once after deploying). Restart the backend after.
seed-structures:
	$(COMPOSE) exec -T backend node scripts/seed-structures.js $(if $(DRY),--dry-run) $(if $(WORLD),--world "$(WORLD)") $(if $(REGEN),--regenerate) $(if $(INVALIDATE),--invalidate)

seed-quests:
	$(COMPOSE) exec -T backend node scripts/seed-quests.js

# --- Catalog art: export / seed (SOMET-572) ------------------------------
#
# Every generated image lives in MinIO with a job-scoped key in a catalog row;
# neither survives a clone. These two targets move the art through git so a
# machine with no GPU shows the same game. Full usage: art-export-seed.md.
#
#   make art-export                        every kind -> backend/seeds/textures/
#   make art-export KIND=skill,item        some kinds
#   make art-export ONLY=Wolf,grass        some subjects (manifest merged)
#   make art-seed                          committed art -> MinIO + catalog rows
#   make art-seed KIND=tile FORCE=1        overwrite art this machine already has
#
# KIND is any of: tile entity skill passive_label item. The per-kind targets
# below (tiles-export, entities-seed, ...) are aliases kept for the documented
# generate -> export -> seamless/cutout -> seed order.
art-export:
	$(COMPOSE) exec -T backend node scripts/export-art.js \
		$(if $(KIND),--kind="$(KIND)") $(if $(ONLY),--only="$(ONLY)")

art-seed:
	$(COMPOSE) exec -T backend node scripts/seed-art.js \
		$(if $(KIND),--kind="$(KIND)") $(if $(ONLY),--only="$(ONLY)") $(if $(FORCE),--force)

# --- Seed/Export (SOMET-639) -----------------------------------------------
#
# Headless twin of the admin Seed/Export tab. GROUP=all = every group, in seed
# order; export/seed refuse to run without an explicit GROUP. Exit 0 ok, 2 a group was refused, 1 error.
#
#   make seed-sync-status [GROUP=items]
#   make seed-sync-export GROUP=items|all
#   make seed-sync-seed   GROUP=items|all [RESOLVE=git|local]
#
# seed refuses (undecided) a group with rows edited here unless RESOLVE is set;
# RESOLVE never overrides a blocked delete or a key clash (those stay local).
# Validation is make-native (no shell sees GROUP/RESOLVE before it is checked).
SEED_SYNC_GROUP_OK = $(and $(GROUP),$(if $(subst _,,$(subst a,,$(subst b,,$(subst c,,$(subst d,,$(subst e,,$(subst f,,$(subst g,,$(subst h,,$(subst i,,$(subst j,,$(subst k,,$(subst l,,$(subst m,,$(subst n,,$(subst o,,$(subst p,,$(subst q,,$(subst r,,$(subst s,,$(subst t,,$(subst u,,$(subst v,,$(subst w,,$(subst x,,$(subst y,,$(subst z,,$(GROUP)))))))))))))))))))))))))))),,ok))
define SEED_SYNC_CHECK_GROUP_REQ
$(if $(SEED_SYNC_GROUP_OK),:,echo 'GROUP=<group id>|all is required (lowercase letters and _ only)' >&2; exit 1)
endef
define SEED_SYNC_CHECK_GROUP_OPT
$(if $(GROUP),$(if $(SEED_SYNC_GROUP_OK),:,echo 'GROUP must be lowercase letters and _ only' >&2; exit 1),:)
endef
define SEED_SYNC_CHECK_RESOLVE
$(if $(RESOLVE),$(if $(filter git local,$(RESOLVE)),:,echo 'RESOLVE must be git or local' >&2; exit 1),:)
endef

seed-sync-status:
	@$(call SEED_SYNC_CHECK_GROUP_OPT)
	$(COMPOSE) exec -T backend node scripts/seed-sync.js status $(if $(GROUP),--group='$(GROUP)')

seed-sync-export:
	@$(call SEED_SYNC_CHECK_GROUP_REQ)
	$(COMPOSE) exec -T backend node scripts/seed-sync.js export $(if $(filter all,$(GROUP)),--all,--group='$(GROUP)')

seed-sync-seed:
	@$(call SEED_SYNC_CHECK_GROUP_REQ)
	@$(call SEED_SYNC_CHECK_RESOLVE)
	$(COMPOSE) exec -T backend node scripts/seed-sync.js seed $(if $(filter all,$(GROUP)),--all,--group='$(GROUP)') $(if $(RESOLVE),--resolve='$(RESOLVE)')

# --- Audio clips -----------------------------------------------------------
#
# Same idea as art-export/art-seed, for music/ambience/sfx clips: a generated
# clip lives in MinIO with a job-scoped storage_key in an audio_clips row, and
# a binding wires it to a world or biome. Neither survives a clone.
#
#   make audio-export                       every kind -> backend/seeds/audio/
#   make audio-export KIND=music,ambience   some kinds
#   make audio-export ONLY=Vale,Forest      some subjects' bound clips (manifest merged)
#   make audio-seed                         committed clips -> MinIO + bindings
#   make audio-seed KIND=sfx FORCE=1        overwrite clips this machine already has
#
# KIND is any of: music ambience sfx. Only clips with at least one binding are
# ever exported; unbound clips stay admin-library-only.
audio-export:
	$(COMPOSE) exec -T backend node scripts/export-audio.js \
		$(if $(KIND),--kind="$(KIND)") $(if $(ONLY),--only="$(ONLY)")

audio-seed:
	$(COMPOSE) exec -T backend node scripts/seed-audio.js \
		$(if $(KIND),--kind="$(KIND)") $(if $(ONLY),--only="$(ONLY)") $(if $(FORCE),--force)

# --- Tile textures -------------------------------------------------------
#
# Three targets, in the order you use them. The first needs an AI provider and
# the GPU it points at; the other two need neither, which is the whole point.
#
#   make tiles-generate PROVIDER="desktop gpu"
#       Pin every tile to that provider, give each one a biome art context if
#       it has none, and draw the textures that are missing. Idempotent: an
#       already-textured tile is skipped unless FORCE=1. Add ONLY=grass,sand to
#       limit it, DRY=1 to see what it would do.
#   make tiles-export
#       Copy the generated PNGs out of MinIO into seeds/textures/tiles/ so they
#       can be committed.
#   make tiles-seed
#       Replay those committed PNGs into MinIO on a machine that has no GPU,
#       and point the catalog at them. FORCE=1 overwrites local art.
#
# PROVIDER accepts the provider's name or its id; omit it to use whichever
# provider is active in Settings.
tiles-generate:
	$(COMPOSE) exec -T backend node scripts/generate-tile-textures.js \
		$(if $(PROVIDER),--provider "$(PROVIDER)") $(if $(FORCE),--force) \
		$(if $(ONLY),--only "$(ONLY)") $(if $(DRY),--dry-run) $(if $(NOPIN),--no-pin) $(if $(NOBIOME),--no-biome)

tiles-export:
	$(MAKE) art-export KIND=tile

# Make the exported textures tile against themselves. Runs on the HOST (needs
# Pillow), not in a container, because no service image carries an image
# library and adding one to shrink a seed asset is a poor trade.
#
# Order matters: generate -> export -> seamless -> seed. CHECK=1 measures the
# seam score without writing (0 is perfect); PREVIEW=grass writes a 2x2 tiling
# to /tmp so a seam is visible if one survives.
tiles-seamless:
	python3 tools/make-tiles-seamless.py $(if $(CHECK),--check) $(if $(PREVIEW),--preview "$(PREVIEW)") \
		$(if $(REPEAT),--repeat $(REPEAT),--repeat 2) $(if $(FORCE),--force)

tiles-seed:
	$(MAKE) art-seed KIND=tile

# --- Entity art ----------------------------------------------------------
#
# The same four steps for props and creatures, with one swap: tiles are ground
# and get made seamless, entities are silhouettes and get their backdrop cut
# out instead. Skipping entities-cutout ships every prop inside an opaque white
# square, so entities-seed refuses art that has not been through it.
#
#   make entities-generate PROVIDER="desktop gpu" OBJECTS=1   # 11 props first
#   make entities-export
#   make entities-cutout
#   make entities-seed
#
# OBJECTS=1 limits the run to world props; CREATURES=1 to the bestiary (293 of
# them). Same PROVIDER/FORCE/ONLY/DRY/NOPIN as the tile target. Each entity
# gets ONE STILL -- directional walk sets remain a sprite-gen job.
#
# CORE=1 is the one that works. It calls the remote service's own concept
# endpoint (/api/generate_core) instead of its A1111 txt2img shim, and the same
# box with the same model answers that endpoint with ONE object, centred, on a
# FLAT backdrop -- which entities-cutout can key out. txt2img on the same box
# returns tilesets and framed cards on checkered backdrops that nothing can
# key. Slower than txt2img, far better output.
#
# LOCAL=1 generates through the in-compose sprite-gen service instead of a
# remote provider, and for entities that is usually what you want. The remote
# SDXL + pixel-art model draws ground textures beautifully and refuses to draw
# an isolated object: ask it for one tree and it returns a tileset of trees or
# a framed gallery card on a checkered backdrop, which no cutout can rescue.
# sprite-gen asks for an isolated subject on a flat field and keys the
# background out itself, so its output arrives already transparent and needs
# no entities-cutout pass. It is sd-turbo on CPU -- about a minute an entity
# against the remote's five seconds.
# One-time (re-runnable) correction: bring every entity_types.prompt in the
# database up to the styled form. The creature seeder is DO NOTHING by design,
# so a seed-file change cannot reach rows that already exist. DRY=1 to preview.
entities-restyle-prompts:
	$(COMPOSE) exec -T backend node scripts/restyle-entity-prompts.js $(if $(DRY),--dry-run)

# --- Art prompt descriptions ---------------------------------------------
#
# SOMET-552. Ask the local LLM to write a real subject description for every
# subject that still needs one, instead of the template
# `a <name>, a fantasy <category>` -- which produced "a darts, a fantasy
# weapon" and drew a DARTBOARD.
#
# CPU work, hours long, and RESUMABLE: a subject that already has a
# description is skipped, so it is safe to interrupt and re-run. Start with
# LIMIT=20 DRY=1 and read what it writes before spending the whole catalogue.
#
#   make art-describe DRY=1 LIMIT=20         preview, store nothing
#   make art-describe KIND=passive_label     one kind at a time
#   make art-describe LENGTH=short           short | medium | long
#   make art-describe STALE=1                also redo ones the catalogue moved under
art-describe:
	$(COMPOSE) exec -T backend node scripts/describe-subjects.js \
		$(if $(KIND),--kind "$(KIND)") $(if $(LENGTH),--length "$(LENGTH)") \
		$(if $(LIMIT),--limit "$(LIMIT)") $(if $(DRY),--dry-run) \
		$(if $(STALE),--stale) $(if $(REDO),--redo) $(if $(WITHART),--with-art)

# Audio prompt writer (spec 2026-09-30 §8). Resumable; safe to kill.
#   make audio-describe DRY=1 LIMIT=20 KIND=creature   preview, store nothing
#   make audio-describe KIND=world,biome               some subject kinds
#   make audio-describe SLOT=hurt                      one slot name
#   make audio-describe STALE=1                        rewrite stale prompts only
#   make audio-describe BOX_ONLY=1                     never use the CPU fallback; wait for the box
audio-describe:
	$(COMPOSE) exec -T backend node scripts/describe-audio-slots.js \
		$(if $(KIND),--kind "$(KIND)") $(if $(SLOT),--slot "$(SLOT)") \
		$(if $(LIMIT),--limit "$(LIMIT)") $(if $(DRY),--dry-run) \
		$(if $(STALE),--stale) $(if $(BOX_ONLY),--box-only)

entities-generate:
	$(COMPOSE) exec -T backend node scripts/generate-entity-textures.js \
		$(if $(PROVIDER),--provider "$(PROVIDER)") $(if $(FORCE),--force) \
		$(if $(ONLY),--only "$(ONLY)") $(if $(DRY),--dry-run) $(if $(NOPIN),--no-pin) \
		$(if $(OBJECTS),--objects-only) $(if $(CREATURES),--creatures-only) $(if $(LOCAL),--local) $(if $(CORE),--core)

entities-export:
	$(MAKE) art-export KIND=entity

entities-cutout:
	python3 tools/cutout-entity-textures.py $(if $(CHECK),--check) $(if $(FORCE),--force)

entities-seed:
	$(MAKE) art-seed KIND=entity
# Regenerate the passive tree and upsert it. Safe to re-run: nodes are upserted
# by their stable generated key, never deleted, so no character_passives row is
# ever orphaned. An admin's edited kind/label/grants survive a plain run --
# pass FORCE=1 to overwrite them from the checked-in spec.
#
#   make seed-passive-tree
#   make seed-passive-tree FORCE=1
seed-passive-tree:
	$(COMPOSE) exec -T backend node scripts/seed-passive-tree.js $(if $(FORCE),--force,)
#make seed-map SPEC=vale-region
#make seed-map SPEC=p5-descent
seed-map:
	$(require-spec)
	$(COMPOSE) exec -T backend sh -c "SPEC=$(SPEC) KEEP_ENTRY=$(KEEP_ENTRY) node scripts/seed-map.js"

clear-maps:
	$(COMPOSE) exec backend node scripts/clear-maps.js

# Specs plus what is currently seeded in `worlds` (needs the stack up).
list-maps:
	$(COMPOSE) exec -T backend node scripts/list-maps.js

# Just the spec names, straight off the host -- works with the stack down.
list-specs:
	@$(SHOW_SPECS)

reseed-map:
	$(require-spec)
	RESEED_SPEC=$(SPEC) $(MAKE) clear-maps
	$(MAKE) seed-catalogs
	$(MAKE) seed-map SPEC=$(SPEC)

# --- Complete seed (runs all seed targets in dependency order) --------------
#
# Seeding order:
#   0. AI provider templates (seeds/sync/ai_provider_templates.json; rows edited
#      on this PC are kept, new/changed presets come from git)
#   1. seed-catalogs      (tiles, biomes, decorations, creatures, loot, classes)
#   2. seed-passive-tree  (passive skill tree)
#   3. seed-quests        (storyline quests)
#   4. art-seed           (committed textures -> MinIO + catalog rows)
#   5. audio-seed         (committed audio clips -> MinIO + bindings)
#   6. seed-map           (default SPEC=vale-region, or pass SPEC=<name>; skip with NO_MAP=1)
#
# Flags passed through:
#   SPEC=<name>           map spec to seed (default: vale-region)
#   NO_MAP=1              skip seeding map
#   FORCE=1               overwrite existing art and force-reseed passive tree
#   KIND=<kinds>          limit art-seed and audio-seed to specific kinds
#   ONLY=<subjects>       limit art-seed and audio-seed to specific subjects
#
seed-all:
	@echo "==> [0/6] Seeding AI provider templates (GPU box presets)..."
	@$(MAKE) --no-print-directory seed-sync-seed GROUP=ai_provider_templates RESOLVE=local
	@echo "==> [1/6] Seeding catalogs (tiles, biomes, creatures, decorations, classes)..."
	@$(MAKE) --no-print-directory seed-catalogs
	@echo "==> [2/6] Seeding passive skill tree..."
	@$(MAKE) --no-print-directory seed-passive-tree $(if $(FORCE),FORCE=$(FORCE),)
	@echo "==> [3/6] Seeding storyline quests..."
	@$(MAKE) --no-print-directory seed-quests
	@echo "==> [4/6] Seeding art textures (MinIO)..."
	@$(MAKE) --no-print-directory art-seed $(if $(KIND),KIND=$(KIND),) $(if $(ONLY),ONLY=$(ONLY),) $(if $(FORCE),FORCE=$(FORCE),)
	@echo "==> [5/6] Seeding audio clips (MinIO)..."
	@$(MAKE) --no-print-directory audio-seed $(if $(KIND),KIND=$(KIND),) $(if $(ONLY),ONLY=$(ONLY),) $(if $(FORCE),FORCE=$(FORCE),)
	@if [ -z "$(NO_MAP)$(NOMAP)" ]; then \
		echo "==> [6/6] Seeding map ($(or $(SPEC),vale-region))..."; \
		$(MAKE) --no-print-directory seed-map SPEC=$(or $(SPEC),vale-region); \
	else \
		echo "==> [6/6] Skipping map seeding (NO_MAP is set)"; \
	fi
	@echo
	@echo "==> All seeds applied successfully!"

seed: seed-all

# --- Orange Pi production stack (SOMET-423) --------------------------------
# compose/orangepi/ is the production-shaped stack: see the README's
# "Production stack (local verification)" section for how to bring it up.

# Behavioral test of compose/orangepi/caddy/Caddyfile against real throwaway
# containers -- its own network, its own stub backend, cleaned up on exit
# either way. Proves actual HTTP routing AND websocket upgrade forwarding,
# not just that the Caddyfile's text looks right (that half is
# backend/tests/orangepi_compose.test.js, which runs on every `node --test`).
# Run this after editing the Caddyfile.
verify-routing:
	bash compose/orangepi/scripts/verify-routing.sh
# --- Orange Pi remote operation (make pi-*) --------------------------------
# Operate the BOARD the way the local stack is operated. Every target is a
# single line because compose/orangepi/scripts/lib.sh holds the ssh transport
# and the step reporting; see the README's "Operating the Orange Pi" section.
#
# These targets never touch the local stack: they run compose ON THE BOARD,
# over ssh, against compose/orangepi/docker-compose.yml there. The local
# equivalents above are the ones without the pi- prefix.

# Run FIRST, before pi-provision. Generates the workstation key if absent --
# never if present -- installs its public half on the board and proves a
# password-free login actually works.
pi-keygen:
	@bash compose/orangepi/scripts/keygen.sh

# Bare board to a running, publicly reachable stack. Idempotent: a second run
# changes nothing and destroys nothing -- the data directory is never touched.
pi-provision:
	@bash compose/orangepi/scripts/provision.sh

# The update path, and what the CI deploy hook calls: reset to the branch tip,
# pull the SHA-tagged image or build on the board, migrate, restart.
pi-deploy:
	@bash compose/orangepi/scripts/deploy.sh

# --- Remote lifecycle ------------------------------------------------------
# The tunnel profile is included, so `pi-up` opens the public URL and
# `pi-down` closes it. Every one of these acts on the BOARD; the local
# equivalents are the same names without the pi- prefix.

pi-up:
	@bash compose/orangepi/scripts/remote.sh compose up -d

pi-down:
	@bash compose/orangepi/scripts/remote.sh compose down --remove-orphans

# The GAME containers only. Restarting cloudflared would take a new random
# trycloudflare hostname -- changing the URL players hold and invalidating
# the deploy hook's registered URL -- for no benefit, since the tunnel
# reconnects to the replacement Caddy by name. `pi-down` + `pi-up` is the
# full cycle when that is genuinely what you want.
pi-restart:
	@bash compose/orangepi/scripts/remote.sh compose restart backend caddy

pi-logs:
	@bash compose/orangepi/scripts/remote.sh compose logs -f --tail 200

pi-status:
	@bash compose/orangepi/scripts/status.sh

pi-tunnel-url:
	@bash compose/orangepi/scripts/remote.sh tunnel-url

# NAME=cloudflare|ngrok. The choice is remembered on the board.
pi-tunnel-start:
	$(if $(NAME),,$(error NAME=cloudflare|ngrok is required))
	@bash compose/orangepi/scripts/tunnel.sh start $(NAME)

pi-tunnel-stop:
	$(if $(NAME),,$(error NAME=cloudflare|ngrok is required))
	@bash compose/orangepi/scripts/tunnel.sh stop $(NAME)

# The board's deploy-hook secret, generated on the board by provisioning.
pi-hook-secret:
	@bash compose/orangepi/scripts/remote.sh hook-secret

# Point GitHub Actions at this board: sets DEPLOY_HOOK_SECRET and
# DEPLOY_HOOK_URL. Re-run after a tunnel restart -- a quick tunnel's hostname
# changes every time.
pi-hook-register:
	@bash compose/orangepi/scripts/hook-register.sh

# Publish a stable address for players that forwards to the board's current
# tunnel hostname, so a reboot does not invalidate every link you handed out.
# Runs from THIS machine, using its gh credentials -- the board holds none.
pi-publish-url:
	@bash compose/orangepi/scripts/publish-url.sh

# One idempotent pass: if the board's tunnel hostname has moved, repair the
# published page and the CI hook URL. Silent when there is nothing to do.
pi-reconcile:
	@bash compose/orangepi/scripts/reconcile-url.sh

# Run that on a timer, so a hostname change after a board reboot heals itself.
# A systemd USER timer -- no root, no new secrets.
pi-watch-install:
	@bash compose/orangepi/scripts/watch-install.sh install

pi-watch-uninstall:
	@bash compose/orangepi/scripts/watch-install.sh uninstall

# --- Remote migrations -----------------------------------------------------
# Migrations are a deploy STEP on this stack, never a side effect of the
# server booting (MIGRATE_ON_BOOT is unset in compose/orangepi). These are for
# running one by hand between deploys.

pi-migrate-up:
	@bash compose/orangepi/scripts/remote.sh backend npm run migrate:up

pi-migrate-status:
	@bash compose/orangepi/scripts/remote.sh compose exec -T db psql -U user -d game_db -c "SELECT name, run_on FROM pgmigrations ORDER BY id DESC LIMIT 20;"

# --- Remote seeding --------------------------------------------------------
# require-spec is the SAME guard the local seed targets use, so a missing or
# misspelled SPEC is rejected on the workstation, before anything reaches the
# network -- and the spec list it prints is read from the host checkout.

pi-seed-catalogs:
	@bash compose/orangepi/scripts/remote.sh backend node scripts/seed-catalogs.js

pi-seed-map:
	$(require-spec)
	@bash compose/orangepi/scripts/remote.sh backend sh -c "SPEC=$(SPEC) KEEP_ENTRY=$(KEEP_ENTRY) node scripts/seed-map.js"

pi-reseed-map:
	$(require-spec)
	@bash compose/orangepi/scripts/remote.sh backend sh -c "RESEED_SPEC=$(SPEC) node scripts/clear-maps.js"
	@bash compose/orangepi/scripts/remote.sh backend node scripts/seed-catalogs.js
	@bash compose/orangepi/scripts/remote.sh backend sh -c "SPEC=$(SPEC) KEEP_ENTRY=$(KEEP_ENTRY) node scripts/seed-map.js"

# --- Interactive -----------------------------------------------------------

# --- Backups (SOMET-400) ---------------------------------------------------
#
# A PULL, from here. The board never needs a credential for this machine, and
# nothing has to reach inward: it is the same ssh path every other pi-* target
# already uses, in the direction it already goes.

pi-backup:
	@bash compose/orangepi/scripts/backup.sh

# Age and content, not merely presence -- a directory full of three-week-old
# dumps looks healthy in a listing and is exactly the failure this guards.
# Non-zero when stale, so it can gate a deploy or drive an alert.
pi-backup-status:
	@bash compose/orangepi/scripts/backup.sh --status

pi-backup-install:
	@bash compose/orangepi/scripts/backup-install.sh install

pi-backup-uninstall:
	@bash compose/orangepi/scripts/backup-install.sh uninstall

# DUMP= a file from the backup directory. Restoring onto the board replaces
# live data and refuses without the explicit flag; --into-local DB= is the safe
# way to inspect a dump first, and is the path the tests exercise.
pi-restore:
	$(if $(DUMP),,$(error DUMP=<file.sql.gz> is required. See: make pi-backup-status))
	@bash compose/orangepi/scripts/restore.sh "$(DUMP)" $(if $(DB),--into-local "$(DB)",--into-board --yes-really-replace-live-data)

pi-shell:
	@bash compose/orangepi/scripts/remote.sh shell

pi-db-shell:
	@bash compose/orangepi/scripts/remote.sh db-shell

# --- Destructive -----------------------------------------------------------
# Requires CONFIRM=<the board's address>. See compose/orangepi/scripts/reset.sh.
pi-reset:
	@bash compose/orangepi/scripts/reset.sh

# --- Host git helper (Seed/Export git buttons) ------------------------------
# Runs on the HOST as your user so it can use your git + SSH setup; the backend
# container has no git and never sees a push key. See tools/git-helper/README.md.
# Stopping goes by pid file, never by process name.
GIT_HELPER_RUN = backend/run
GIT_HELPER_PORT_ENV = $(if $(GIT_HELPER_PORT),GIT_HELPER_PORT=$(GIT_HELPER_PORT),)

git-helper:
	@mkdir -p $(GIT_HELPER_RUN) && chmod 700 $(GIT_HELPER_RUN)
	@if [ -f $(GIT_HELPER_RUN)/git-helper.pid ] && kill -0 $$(cat $(GIT_HELPER_RUN)/git-helper.pid) 2>/dev/null; then \
	  echo "git-helper already running (pid $$(cat $(GIT_HELPER_RUN)/git-helper.pid)); 'make git-helper-stop' first"; exit 1; fi
	@$(GIT_HELPER_PORT_ENV) setsid nohup node tools/git-helper/server.js >$(GIT_HELPER_RUN)/git-helper.log 2>&1 </dev/null & echo $$! >$(GIT_HELPER_RUN)/git-helper.pid
	@sleep 1
	@if kill -0 $$(cat $(GIT_HELPER_RUN)/git-helper.pid) 2>/dev/null; then \
	  cat $(GIT_HELPER_RUN)/git-helper.log; echo "pid $$(cat $(GIT_HELPER_RUN)/git-helper.pid), log $(GIT_HELPER_RUN)/git-helper.log"; \
	else echo "git-helper failed to start:"; cat $(GIT_HELPER_RUN)/git-helper.log; rm -f $(GIT_HELPER_RUN)/git-helper.pid; exit 1; fi

git-helper-stop:
	@sock="$(abspath $(GIT_HELPER_RUN))/git-helper.sock"; \
	if [ -f $(GIT_HELPER_RUN)/git-helper.pid ]; then \
	  pid=$$(cat $(GIT_HELPER_RUN)/git-helper.pid); kill $$pid 2>/dev/null || true; \
	  echo "git-helper: SIGTERM sent to pid $$pid, draining (up to 130s)"; \
	  i=0; while kill -0 $$pid 2>/dev/null && [ $$i -lt 433 ]; do sleep 0.3; i=$$((i+1)); done; \
	  if kill -0 $$pid 2>/dev/null; then echo "error: git-helper pid $$pid is still alive after 130s; pid file kept ($(GIT_HELPER_RUN)/git-helper.pid)"; exit 1; fi; \
	  rm -f $(GIT_HELPER_RUN)/git-helper.pid; \
	else echo "git-helper: no pid file, nothing to stop"; fi; \
	if ss -xln 2>/dev/null | grep -F "$$sock"; then echo "error: something is still listening on $$sock"; exit 1; fi; \
	$(if $(GIT_HELPER_PORT),if ss -tln 2>/dev/null | grep -E "127\.0\.0\.1:$(GIT_HELPER_PORT)[[:space:]]"; then echo "error: something is still listening on 127.0.0.1:$(GIT_HELPER_PORT)"; exit 1; fi; ,) \
	echo "git-helper stopped (nothing listening on $$sock$(if $(GIT_HELPER_PORT), or 127.0.0.1:$(GIT_HELPER_PORT),))"

git-helper-status:
	@if [ -f $(GIT_HELPER_RUN)/git-helper.pid ] && kill -0 $$(cat $(GIT_HELPER_RUN)/git-helper.pid) 2>/dev/null; then \
	  echo "git-helper running, pid $$(cat $(GIT_HELPER_RUN)/git-helper.pid)"; head -1 $(GIT_HELPER_RUN)/git-helper.log; \
	else echo "git-helper not running (make git-helper)"; fi

# --- Host tunnel helper (Tunnels admin tab) ---------------------------------
# Same shape as git-helper; see tools/tunnel-helper/README.md. `make dev` starts the helper
# if it is not running (tunnel-helper-ensure) but NEVER a tunnel: those start only from the tab.
tunnel-helper:
	@mkdir -p $(GIT_HELPER_RUN) && chmod 700 $(GIT_HELPER_RUN)
	@if [ -f $(GIT_HELPER_RUN)/tunnel-helper.pid ] && kill -0 $$(cat $(GIT_HELPER_RUN)/tunnel-helper.pid) 2>/dev/null; then \
	  echo "tunnel-helper already running (pid $$(cat $(GIT_HELPER_RUN)/tunnel-helper.pid)); 'make tunnel-helper-stop' first"; exit 1; fi
	@setsid nohup node tools/tunnel-helper/server.js >$(GIT_HELPER_RUN)/tunnel-helper.log 2>&1 </dev/null & echo $$! >$(GIT_HELPER_RUN)/tunnel-helper.pid
	@sleep 1
	@if kill -0 $$(cat $(GIT_HELPER_RUN)/tunnel-helper.pid) 2>/dev/null; then \
	  cat $(GIT_HELPER_RUN)/tunnel-helper.log; echo "pid $$(cat $(GIT_HELPER_RUN)/tunnel-helper.pid), log $(GIT_HELPER_RUN)/tunnel-helper.log"; \
	else echo "tunnel-helper failed to start:"; cat $(GIT_HELPER_RUN)/tunnel-helper.log; rm -f $(GIT_HELPER_RUN)/tunnel-helper.pid; exit 1; fi

# Start only when no live pid file; a failure to start never fails `make dev`.
tunnel-helper-ensure:
	@if [ -f $(GIT_HELPER_RUN)/tunnel-helper.pid ] && kill -0 $$(cat $(GIT_HELPER_RUN)/tunnel-helper.pid) 2>/dev/null; then \
	  echo "tunnel-helper already running (pid $$(cat $(GIT_HELPER_RUN)/tunnel-helper.pid))"; \
	else $(MAKE) --no-print-directory tunnel-helper || echo "tunnel-helper did not start (Tunnels tab unavailable); continuing"; fi

tunnel-helper-stop:
	@sock="$(abspath $(GIT_HELPER_RUN))/tunnel-helper.sock"; \
	if [ -f $(GIT_HELPER_RUN)/tunnel-helper.pid ]; then \
	  pid=$$(cat $(GIT_HELPER_RUN)/tunnel-helper.pid); kill $$pid 2>/dev/null || true; \
	  echo "tunnel-helper: SIGTERM sent to pid $$pid, draining (up to 100s)"; \
	  i=0; while kill -0 $$pid 2>/dev/null && [ $$i -lt 333 ]; do sleep 0.3; i=$$((i+1)); done; \
	  if kill -0 $$pid 2>/dev/null; then echo "error: tunnel-helper pid $$pid is still alive after 100s; pid file kept ($(GIT_HELPER_RUN)/tunnel-helper.pid)"; exit 1; fi; \
	  rm -f $(GIT_HELPER_RUN)/tunnel-helper.pid; \
	else echo "tunnel-helper: no pid file, nothing to stop"; fi; \
	if ss -xln 2>/dev/null | grep -F "$$sock"; then echo "error: something is still listening on $$sock"; exit 1; fi; \
	echo "tunnel-helper stopped (nothing listening on $$sock). Running tunnels keep running."

tunnel-helper-status:
	@if [ -f $(GIT_HELPER_RUN)/tunnel-helper.pid ] && kill -0 $$(cat $(GIT_HELPER_RUN)/tunnel-helper.pid) 2>/dev/null; then \
	  echo "tunnel-helper running, pid $$(cat $(GIT_HELPER_RUN)/tunnel-helper.pid)"; head -1 $(GIT_HELPER_RUN)/tunnel-helper.log; \
	else echo "tunnel-helper not running (make tunnel-helper)"; fi

# --- Host Orange Pi helper (Pi admin tab) -----------------------------------
# Same shape as git-helper; see tools/pi-helper/README.md. Never runs on the board.
pi-helper:
	@mkdir -p $(GIT_HELPER_RUN) && chmod 700 $(GIT_HELPER_RUN)
	@if [ -f $(GIT_HELPER_RUN)/pi-helper.pid ] && kill -0 $$(cat $(GIT_HELPER_RUN)/pi-helper.pid) 2>/dev/null; then \
	  echo "pi-helper already running (pid $$(cat $(GIT_HELPER_RUN)/pi-helper.pid)); 'make pi-helper-stop' first"; exit 1; fi
	@setsid nohup node tools/pi-helper/server.js >$(GIT_HELPER_RUN)/pi-helper.log 2>&1 </dev/null & echo $$! >$(GIT_HELPER_RUN)/pi-helper.pid
	@sleep 1
	@if kill -0 $$(cat $(GIT_HELPER_RUN)/pi-helper.pid) 2>/dev/null; then \
	  cat $(GIT_HELPER_RUN)/pi-helper.log; echo "pid $$(cat $(GIT_HELPER_RUN)/pi-helper.pid), log $(GIT_HELPER_RUN)/pi-helper.log"; \
	else echo "pi-helper failed to start:"; cat $(GIT_HELPER_RUN)/pi-helper.log; rm -f $(GIT_HELPER_RUN)/pi-helper.pid; exit 1; fi

pi-helper-stop:
	@sock="$(abspath $(GIT_HELPER_RUN))/pi-helper.sock"; \
	if [ -f $(GIT_HELPER_RUN)/pi-helper.pid ]; then \
	  pid=$$(cat $(GIT_HELPER_RUN)/pi-helper.pid); kill $$pid 2>/dev/null || true; \
	  echo "pi-helper: SIGTERM sent to pid $$pid, draining (up to 40s)"; \
	  i=0; while kill -0 $$pid 2>/dev/null && [ $$i -lt 133 ]; do sleep 0.3; i=$$((i+1)); done; \
	  if kill -0 $$pid 2>/dev/null; then echo "error: pi-helper pid $$pid is still alive after 40s; pid file kept ($(GIT_HELPER_RUN)/pi-helper.pid)"; exit 1; fi; \
	  rm -f $(GIT_HELPER_RUN)/pi-helper.pid; \
	else echo "pi-helper: no pid file, nothing to stop"; fi; \
	if ss -xln 2>/dev/null | grep -F "$$sock"; then echo "error: something is still listening on $$sock"; exit 1; fi; \
	echo "pi-helper stopped (nothing listening on $$sock)"

pi-helper-status:
	@if [ -f $(GIT_HELPER_RUN)/pi-helper.pid ] && kill -0 $$(cat $(GIT_HELPER_RUN)/pi-helper.pid) 2>/dev/null; then \
	  echo "pi-helper running, pid $$(cat $(GIT_HELPER_RUN)/pi-helper.pid)"; head -1 $(GIT_HELPER_RUN)/pi-helper.log; \
	else echo "pi-helper not running (make pi-helper)"; fi

# The client's skill catalog is GENERATED from the server's (backend/seeds/data/skills.js).
# Run this after editing that file; `make skills-check` is the CI form.
.PHONY: skills-sync skills-check
skills-sync:
	$(COMPOSE) exec -T frontend npm run skills:generate

skills-check:
	$(COMPOSE) exec -T frontend npm run skills:check

# A throwaway, freshly migrated AND seeded database for the whole backend suite (see
# backend/scripts/testdb.js): proves a clean install works and keeps tests off the dev
# database. ARGS passes files through, e.g. make test-clean ARGS="tests/gems_db.test.js".
.PHONY: test-clean test-db-reset test-db-drop
test-clean:
	$(COMPOSE) exec -T backend node scripts/testdb.js run $(if $(ARGS),-- $(ARGS),)

test-db-reset:
	$(COMPOSE) exec -T backend node scripts/testdb.js reset

test-db-drop:
	$(COMPOSE) exec -T backend node scripts/testdb.js drop

# What a weapon costs, on average, to enchant to each level (odds x scroll prices); tune against it.
.PHONY: enchant-cost
enchant-cost:
	$(COMPOSE) exec -T backend node scripts/enchant-cost.js

# The EXTRA build guides (the 2nd and 3rd build of each class in the U window) are GENERATED: the passive routes are
# laid out on the real passive tree from this database, the text comes from frontend/scripts/build-guides/texts/.
# Run after editing those texts or the weights, or after the passive tree changes.
.PHONY: build-guides
build-guides:
	$(COMPOSE) exec -T backend node scripts/dump-passive-tree.js > frontend/scripts/build-guides/.tree.json
	$(COMPOSE) exec -T frontend npx vite-node scripts/build-guides/generate.mjs
