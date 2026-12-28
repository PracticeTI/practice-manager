# One-shot worker stack for production. Standalone: never combine it with compose.yml,
# which runs the same workers inline inside the core container.
#
#   cp deploy/docker/env/oneshot.env.example deploy/docker/env/oneshot.env
#   $EDITOR deploy/docker/env/oneshot.env              # DATABASE_URL, CORE_BACKEND_SECRET
#   docker compose -f deploy/docker/compose.oneshot.yml build
#   docker compose -f deploy/docker/compose.oneshot.yml --profile oneshot run --rm workers
#   docker compose -f deploy/docker/compose.oneshot.yml up -d
#
# `scheduler` repeats one drain cycle per interval; `workers` is that same cycle as a
# one-off, for a manual retry or a platform job. A cycle exits once the queues are empty,
# so a failure retries on the next tick instead of wedging a long-lived poller.
#
# The core app is deployed separately and stays the only HTTP server. Give it
# INLINE_WORKERS=true so queue writes and reads stay in PostgreSQL, but no
# *_WORKER_ENABLED flag, or it will poll as well as this stack.

# Local development can opt in to one-shot database migrations:
#
# Add DB_MIGRATION_WORKER_ENABLED=true to deploy/docker/env/oneshot.env, then run:
#
#   docker compose -f deploy/docker/compose.oneshot.dev.yml --profile oneshot run --rm workers --only migrations
#
# This worker is always blocked outside NODE_ENV=development / APP_ENV=development.