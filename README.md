# Practice Manager

Practice Manager is an open-source project for managing allied-health practices.

![Practice Manager admin dashboard](docs/images/admin-dashboard.png)

## Project structure

The repository is laid out as an npm-workspaces monorepo. `apps/` holds deployable
processes, `packages/` holds code they import, and `deploy/` holds the packaging and
hosting configuration for each deployment mode.

```text
practice-manager/
├── apps/
│   ├── core/                  # Next.js app: public site, /admin, /api/*
│   │   ├── src/app/
│   │   ├── src/components/
│   │   ├── src/admin-ui/
│   │   ├── src/lib/           # app wiring; business logic lives in packages/
│   │   ├── public/
│   │   ├── content/           # report templates and seeded content files
│   │   ├── middleware.js
│   │   ├── next.config.js
│   │   └── package.json
│   │
│   ├── runtime/               # worker, queue and health service
│   │   ├── src/app/api/       # health, */queue, */worker/run
│   │   ├── src/instrumentation.js  # starts the enabled worker poll loops
│   │   ├── src/lib/           # route auth, request parsing, response shapes
│   │   └── package.json
│   │
│   └── desktop/               # Desktop shell around the core app
│       ├── main/              # Electron main process + the shared launch plan
│       ├── preload/           # contextBridge API surface
│       ├── src/
│       │   ├── preflight.js   # Node, PostgreSQL and schema checks
│       │   ├── setup.js       # create the database, apply the schema
│       │   ├── version.js     # engines range check
│       │   └── cli.js         # preflight / setup / serve commands
│       ├── test/
│       └── package.json
│
├── packages/
│   ├── contracts/             # queue/worker payloads, service auth, plugin manifest
│   ├── db/                    # client, schema, migrations, seeds, RLS policies, scoped connection
│   │   ├── src/
│   │   ├── migrations/
│   │   └── seeds/
│   ├── jobs/                  # worker cycles shared by runtime and desktop inline mode
│   ├── privacy/               # de-identification, egress policy, identity handling
│   ├── practice/              # domain logic: patients, cases, notes, appointments, billing
│   ├── ai/                    # provider clients, model catalog, usage accounting
│   ├── storage/               # adapter interface plus local, volume and object backends
│   ├── identity/              # local single-user, local accounts, OAuth; role model
│   ├── branding/              # default domain, design tokens, private-overlay accessors
│   └── config/                # deployment profile and capability resolution
│       └── src/profiles/      # solo-desktop.js, solo-docker.js, lan.js, cloud.js
│
├── src/private/               # optional operator extension layer (not committed; see below)
│
├── deploy/
│   ├── desktop/               # Electron builder config, signing, update feed
│   ├── docker/                # Dockerfiles, Solo and one-shot compose files, env/
│   ├── lan/                   # TLS termination, backup and restore, upgrade assets
│   └── cloud/                 # Vercel config, Cloud Run job specs, infrastructure defaults
│
├── scripts/                   # development and maintenance scripts
├── test/e2e/                  # cross-app tests; unit tests sit beside their package
├── docs/                      # goals, guides, architecture, deployment, security, roadmap
└── package.json               # npm workspaces, single version and release train
```

Documentation is organised under `docs/`:

- `docs/introduction/` — project goals and concepts
- `docs/user-guide/` — guidance for people using Practice Manager
- `docs/developer-guide/` — development setup and contribution details
- `docs/architecture/` — system design and technical decisions
- `docs/deployment/` — installation and operations guidance, with one page per mode under `docs/deployment/modes/`
- `docs/security/` — security policy and guidance
- `docs/roadmap/` — planned work and project direction
- [`docs/licensing.md`](docs/licensing.md) — licence scope, grant and trademark rule
- [`docs/product-commitments.md`](docs/product-commitments.md) — free vs paid, funding and governance
- [`docs/developer-guide/versioning.md`](docs/developer-guide/versioning.md) — versioning and release process
- [`docs/security/authentication.md`](docs/security/authentication.md) — current admin authentication and identity specification
- [`docs/roadmap/federated-auth.md`](docs/roadmap/federated-auth.md) — planned Google and Microsoft sign-in

## Development

Everything runs from the workspace root:

```bash
npm install          # installs every workspace
npm run build        # production build of apps/core
npm test             # every workspace's test suite
npm run dev          # core on http://localhost:3000
npm run dev:runtime  # worker/queue service on http://localhost:3003
```

`apps/runtime` is only needed when the workers run as their own deployable; a
single-install deployment runs them inside `apps/core` (see [Inline workers](#inline-workers)).

## Deployment modes

Every mode runs the same `apps/core` and `packages/*`; they differ in hosting,
identity, storage and how worker jobs execute. Modes are expressed as profiles in
`packages/config`, not as separate source trees.

| Mode | Core | Workers | Database | Storage | Identity |
|------|------|---------|----------|---------|----------|
| Solo (Desktop) | Electron shell, loopback only | inline | locally installed PostgreSQL | local files | single local operator |
| Solo (Docker) | container | sidecar container or inline | compose PostgreSQL | volume | single local operator |
| LAN | container behind reverse proxy | sidecar container | compose or external PostgreSQL | volume or NAS | local practice accounts |
| Cloud | managed host (e.g. Vercel) | managed one-shot jobs | managed PostgreSQL | object storage | OAuth / admin JWT |

Row-level security is a capability flag rather than an invariant: it is enforced where
more than one principal can reach the database (LAN, Cloud) and skipped where the app
connects as a single local operator.

Solo editions set `PRACTICE_MANAGER_EDITION=solo`. A single practice has no public website
by default, so the root route redirects to `/admin` instead of rendering the marketing home
page; hosted deployments (the default) keep the public site at `/`. The per-domain **Website**
toggle in Admin → Settings → Domains → Features overrides that default: turning it on serves
the domain's website at `/` on a solo install, and turning it off sends `/` to `/admin` on a
hosted one.

## File storage

Every uploaded file has a row in PostgreSQL and bytes that live in one of four backends:
the database (the default), a local directory, Amazon S3 or Google Cloud Storage. The
backend is chosen per practice in Admin → Settings → Domains → Features → File storage;
the bucket, directory and credentials come from the deployment's `FILE_STORAGE_*`
variables.

The Files page (`/admin/files`) lists a practice's whole upload library — patient files
and practice-level files that belong to no patient — and is opt-in per domain
(`filesEnabled`, off by default). Solo (Desktop) and Solo (Docker) typically point
`FILE_STORAGE_DIR` at local or volume storage; Cloud uses `s3` or `gcs` because a
serverless filesystem is ephemeral. Details, key layout and the full variable list:
[docs/file-storage.md](docs/file-storage.md).

## Desktop setup

Solo (Desktop) does not bundle or require Docker, and the installer targets **macOS and
Windows** only. On first launch the app opens a setup wizard:

- **Local database (default, recommended)** — Practice Manager runs a private PostgreSQL
  cluster with the bundled portable binaries (`embedded-postgres`), stored under the app's
  userData directory and listening on loopback only. No separate PostgreSQL install is
  needed; the shell starts and stops the cluster with the app and applies pending migrations
  on every launch.
- **Advanced options** — connect to an existing PostgreSQL server by connection string
  (optionally creating the database), or follow the Supabase free-plan guide. The guide
  recommends the **Australia (Sydney) — `ap-southeast-2`** region for data residency; the
  region cannot be changed after the project is created. Use the session pooler connection
  string (port 5432), not the transaction pooler (6543), for migrations.

The wizard generates a JWT secret and a real superadmin identity — a generated handle/email
(`admin-<id>@desktop.local`) and random password (there is no account form to fill in) — and
applies `packages/db/supabase/migrations` from the bundled copy. It seeds the account into
`admin_users`, `users`, `user_emails` and `user_credentials`; the desktop window signs itself in
automatically with that email and password through `/api/auth/login`, the same identity login
hosted deployments use. Passwords are stored only in `user_credentials`. Settings live under the
app's userData directory (`settings.json`, owner-only permissions; local cluster settings in
`local-postgres.json`).

On Solo, the generated superadmin credentials live in `settings.json`; if that file is lost,
delete it (keep `local-postgres.json`) and reopen the app to run setup again — it creates a new
superadmin identity without touching existing data. On a hosted or self-hosted database, run the
superadmin seed against the database (`npm run seed:superadmin --workspace
@practice-manager/core -- --email <address> --apply`) and accept the invite link to set the
password.

No Node.js or PostgreSQL installation is required: the core server runs on **Electron's
embedded Node 24 runtime** (spawned with `ELECTRON_RUN_AS_NODE=1`), and the default database
option manages its own PostgreSQL cluster. **Redis** is only needed if the operator enables
queue-backed workers instead of inline jobs.

`apps/desktop/preflight` checks the runtime and database on launch and reports actionable
failures. The CLI helpers run without Electron, so they can be used over a support call:

```bash
npm run preflight --workspace @practice-manager/desktop          # checklist, exit 1 on failure
npm run preflight --workspace @practice-manager/desktop -- --json # same, for the setup wizard
npm run setup --workspace @practice-manager/desktop              # create the database, apply the schema
```

`setup` creates the database when it is missing and then runs the shared migration runner
(`apps/core/src/lib/migrations.js`), so `preflight` afterwards passes end to end.

The Electron shell (`npm start --workspace @practice-manager/desktop`) runs the same
preflight before it opens a window: an unsupported runtime, an unreachable database or an
unbuilt app each produce a dialog naming the fix instead of a blank window. When the checks
pass it starts the self-contained server on a free loopback port with
`INLINE_WORKERS=true` (using Electron's embedded Node 24 runtime), waits for `/api/health`,
then loads it. `npm run serve --workspace @practice-manager/desktop` does the same without a
window (`-- --once` exits as soon as health answers), which is how the automated check
exercises the launch path.

### Packaging

```bash
npm run build:desktop
npm run package:dir --workspace @practice-manager/desktop    # unpacked app, for testing
npm run package --workspace @practice-manager/desktop        # dmg / zip / nsis
```

Desktop builds are architecture-specific. macOS releases are packaged separately for
Intel (`x64`) and Apple Silicon (`arm64`). Windows currently ships an `x64` installer;
`embedded-postgres` has no Windows ARM64 binary in the supported package yet.

The private overlay is for the hosted deployment only, so the desktop build uses the public
core tree: `build:desktop` builds `apps/core` with the private overlay excluded (removing and
restoring a mounted overlay around the build), then stages the Next.js standalone server
(app code, traced `node_modules`, static assets, `public/`, report templates) plus the
migration SQL and runner under `deploy/desktop/.stage/standalone`, which `electron-builder`
ships as `resources/app/standalone`. A clean public checkout can also use `npm run build`
followed by `npm run prepare:standalone --workspace @practice-manager/desktop`. The Electron
bundle contains the shell, the setup wizard and the portable PostgreSQL binaries for the
local-database option; the core server runs on Electron's embedded Node 24 runtime, so no
system Node.js is required.

The packaged app resolves its server from `Contents/Resources/app/standalone` and spawns it
with its own executable (`ELECTRON_RUN_AS_NODE=1`), so a Finder/Start Menu launch needs
nothing on `PATH`. Releases still need an application icon and paid signing/notarisation;
local builds are ad-hoc signed on macOS and trigger the usual Gatekeeper/SmartScreen
warnings.

## Inline workers

A single-install deployment has no second process for the worker service, so the queue
pollers run inside the core app. Set `INLINE_WORKERS=true` plus the flag for each worker
you want, for example:

```bash
INLINE_WORKERS=true
REPORT_WORKER_ENABLED=true
SCRIBE_WORKER_ENABLED=true
EMAIL_WORKER_ENABLED=true
```

Flags take the literal `true` (the workers' own rule); `1` is not accepted. Workers are
inert unless both `INLINE_WORKERS` and their own flag are set. Deployments that point at a
runtime service through `DOMAIN_BACKEND_URL` should leave `INLINE_WORKERS` unset so the web
process does not poll as well. That service is [apps/runtime](apps/runtime/README.md): it
serves the queue, status and worker routes and starts the same poll loops — selected by the
same flags — from `src/instrumentation.js`.

`INLINE_WORKERS=true` also moves *queue writes and reads* into the database. The routes
that would POST to the runtime service now insert the queue row directly, and the status
polls and formal-report load/save read the local tables instead. Enabling the workers and
enabling the bridge cannot drift apart and leave work queued with nothing to consume it.
Without the flag, both halves keep going to `DOMAIN_BACKEND_URL`.

`packages/jobs` also runs as a one-shot drain, which suits a container, a cron entry or a
manual retry:

```bash
npm run jobs:once                          # every enabled worker, one cycle each
node packages/jobs/src/cli.js --only report
```

## One-shot workers

A deployment can drain the queues on a timer instead of polling in a long-lived process: a
scheduler repeats `npm run jobs:once`, and each cycle exits once the queues are empty, so a
failure retries on the next tick. Both compose files below are standalone — do not combine
them with `compose.yml`, which runs the same workers inline in the core container.

```bash
cp deploy/docker/env/oneshot.env.example deploy/docker/env/oneshot.env

# development — a cycle against `npm run dev` and PostgreSQL on this machine
docker compose -f deploy/docker/compose.oneshot.dev.yml --profile oneshot run --rm workers
docker compose -f deploy/docker/compose.oneshot.dev.yml up -d scheduler   # every 60s

# production — worker image, a one-off run plus a scheduler (every 200s)
docker compose -f deploy/docker/compose.oneshot.yml build
docker compose -f deploy/docker/compose.oneshot.yml --profile oneshot run --rm workers
docker compose -f deploy/docker/compose.oneshot.yml up -d
```

`deploy/docker/env/oneshot.env` is the stack's whole environment — the worker flags, the
deployment settings, and the credentials the enabled workers need (a sender and key for
email, a model-vendor key for reports and analysis). It is the only copy either file reads.
Set `DATABASE_URL` there for production; optional tuning (queue table names, batch sizes,
poll intervals) is documented in [apps/runtime/.env.example](apps/runtime/.env.example) and
can be added to the same file.

A missing credential fails the queued item, not the cycle: an email without a key stays
queued with the reason in `outbound_messages.error_message`, and the scheduler still
reports healthy. Turn a worker off in that file when the deployment does not use it.

`DATABASE_URL` has to resolve inside a container — `localhost` is the container itself — so
the development stack sets it in `oneshot.env` to the host's PostgreSQL role at
`host.docker.internal`. `DOCKER_DATABASE_URL=... docker compose ...` points either stack at
another database without editing the env file. A cycle with no database fails rather than
reporting an empty queue. The production scheduler keeps a health file and reports
unhealthy when the last cycle is older than the interval plus ten minutes;
`SCHEDULER_ENABLED=false` leaves it running without cycles, and
`SCHEDULER_INTERVAL_SECONDS` sets the interval.

`INLINE_WORKERS` and this stack are alternatives, not a pair to switch on together. A core
that writes queue rows straight to PostgreSQL still needs `INLINE_WORKERS=true`, but it
must not set any `*_WORKER_ENABLED` flag while `oneshot.env` is the consumer — otherwise it
polls as well as the scheduler.

`oneshot-run.sh` is a POSIX shell script, and a CRLF checkout breaks it: the container
exits with `syntax error: unexpected word (expecting "in")` because `then` and `in` arrive
with a trailing carriage return. `.gitattributes` pins `*.sh` to LF, since Windows checks
out with `core.autocrlf=true` by default — re-checkout the script if your copy predates
that rule.

## AI Providers

AI calls are provider-agnostic: routes and jobs go through `apps/core/src/lib/ai/chat.js`, which
dispatches to whichever vendor is configured instead of hardcoding an endpoint.

| Provider | Key env vars | Default model |
|----------|--------------|---------------|
| OpenAI | `OPENAI_API_KEY` | `gpt-6.2-sol` |
| Claude (Anthropic) | `CLAUDE_API_KEY` or `ANTHROPIC_API_KEY` | `claude-sonnet-5-5` |
| Gemini (Google) | `GEMINI_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY` | `gemini-4-hydrogen` |
| DeepSeek | `DEEPSEEK_API_KEY` | `deepseek-flash` |
| OpenRouter | `OPENROUTER_API_KEY` | `minimax/minimax-m4` |

OpenAI and OpenRouter can cover the Assistant, reporting/analysis/scribe jobs, web search and
transcription from one key. Gemini supports those three services on paper, but the jobs worker has
no Gemini chat transport yet. OpenRouter's transcription catalogue includes hosted and open-weight
speech models (for example `openai/gpt-transcribe`, `elevenlabs/scribe-v2-medical`,
`nvidia/nemotron-3.5-transcribe`, `qwen/qwen3-asr-1.7b`). Claude has no transcription, and DeepSeek
has neither web search nor transcription. Per-service choices live in Admin → Settings → AI
services, seeded from `AI_WEB_SEARCH_PROVIDER` and `AI_TRANSCRIPTION_PROVIDER`.

The dashboard setup prompt also offers a guided AI setup that saves to the database without editing
environment variables or restarting: pick OpenAI or OpenRouter as one provider for every feature,
or use the advanced option to choose a provider/model per service (chat, web search, transcription)
with a key for each provider used. `/api/ai/setup` writes the domain vendor/model/assistant settings,
clears stale per-feature overrides so the setup applies everywhere, stores provider keys in
`domain_settings.aiProviderApiKeys` (masked on read), and saves the service selections. Keys saved
in the domain are resolved for web search, live transcription and queued report/analysis/scribe
jobs as well as direct chat calls.

Selection order is per-domain setting -> `AI_PROVIDER` -> OpenAI. Model selection is
per-domain -> provider `*_MODEL` -> `AI_MODEL` -> provider default.
`GET /api/ai/providers/status` reports which providers have keys, and `?validate=true` probes
their `/models` endpoint.

Domain Settings → AI & Defaults can pin a provider and model preset per AI feature (intake
assistant, booking assistant, Quote Writer, and the Admin AI Assistant). A preset stores
`{ provider, tier }` in `domain_settings.aiFeaturePresets`; the model comes from the same
Flagship/Balanced/Value catalog Reporting Settings uses (`ai_provider_model_catalog_v1`, edited in
Admin → Settings → API Integrations). A feature with no preset inherits the domain's AI
vendor/model; the Admin AI Assistant instead falls back to its own assistant settings, which can
still use Google Vertex AI. The domain API key and base URL are only sent to the vendor they were
saved for; other providers use their environment key.

Each feature page also has a kebab menu that saves a per-feature provider, model, base URL and API
key override to `domain_settings.aiFeatureConfigs` via `/api/settings/feature-ai` (assistant,
reports, analysis, transcript transcription and summarisation). Worker jobs and live transcription
resolve the override before the domain/report defaults; the stored key is never returned by reads
and is preserved on a full domain-settings save unless explicitly replaced.

A model id that belongs to another vendor (for example `claude-*` with `openai`) is rejected
before the request is sent. OpenRouter accepts model ids from its full catalog (for example
`anthropic/claude-sonnet-4`) and exposes the live model list in Admin -> Settings -> API Integrations.

## Solo (Docker)

```bash
cp deploy/docker/env/solo.env.example deploy/docker/env/solo.env   # set POSTGRES_PASSWORD and JWT_SECRET
docker compose -f deploy/docker/compose.yml --env-file deploy/docker/env/solo.env up -d --build
curl http://localhost:3000/api/health
```

One application container plus its database. The container runs the queue workers itself
(`INLINE_WORKERS=true`) and serves the solo edition (`PRACTICE_MANAGER_EDITION=solo`), so
`/` opens the admin portal and there is no runtime service to deploy. On start it applies
`npm run db:init` — the migrations in `packages/db/supabase/migrations`, which create every
table a fresh install needs — before serving. `DATABASE_URL` sets `sslmode=disable` because the
database is only
reachable on the compose network and is never published; add TLS before exposing one on a
LAN. The image builds from the repository root (`deploy/docker/Dockerfile.core`), so a
change to `apps/core` or `packages/jobs` rebuilds it.

`npm run db:init --workspace @practice-manager/core` is also the migration path for a
non-container install (desktop). It needs `DATABASE_URL` (or `.env.local`), records applied
versions so a second run is a no-op, adopts the baseline on a database that already has the
schema but no history, and exits non-zero if a migration fails. A superadmin can also apply
pending migrations from **Dev Tools → Migrations** on `/admin/settings` after confirming the warning;
configure `DATABASE_MIGRATION_URL` (or `SUPABASE_OWNER_URL`) with an owner credential when the
runtime database connection is constrained. CI also runs
`npm run db:check-drift`, which verifies the migration set is current and rejects schema
DDL in normal runtime modules. Database tables must be provisioned before the application
starts; runtime request paths do not create or alter them. `db:init --bootstrap` and the
`EMAIL_QUEUE_TABLE` override have been removed; outbound mail always uses the
migration-owned `outbound_messages` table.

## Domain branding and extensions

The public distribution ships a single unbranded `default` domain and no customer
names, brand assets or site content. Additional domains and branding are supplied at
build time by an optional **extension layer**: an operator-owned tree whose paths mirror
this repository's layout. The core contains only generic accessors, so a build with no
extension layer succeeds and serves the default domain.

A deployment that does supply branding must make its build fail when the layer is
missing, rather than silently serving the default domain under someone else's
hostname. See [docs/architecture/domain-extension.md](docs/architecture/domain-extension.md).

This is a branding boundary, not a licensing one. The extension layer carries names,
imagery and per-site content; it never carries clinical capability. Per
[LICENSE](LICENSE), the code in this repository is AGPL-3.0 and Asentic retains the right
to offer the software under separate commercial terms. A managed or hosted arrangement
changes who operates the software, not what it can do.

## License

Practice Manager is licensed under the GNU Affero General Public License,
version 3. See [LICENSE](LICENSE) for the license terms and project notice, and
[docs/licensing.md](docs/licensing.md) for the trademark and free/paid policy.
