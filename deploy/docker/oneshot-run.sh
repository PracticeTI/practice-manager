#!/bin/sh
# One worker cycle for the one-shot stacks (compose.oneshot.yml, compose.oneshot.dev.yml).
#
# A container reaches a database on the Docker host through `host.docker.internal`, not
# `localhost`, so an operator can point a cycle at another database without editing the
# deployment's env file. Empty means "use DATABASE_URL as configured".
if [ -n "$DOCKER_DATABASE_URL_OVERRIDE" ]; then
  export DATABASE_URL="$DOCKER_DATABASE_URL_OVERRIDE"
fi

# `localhost` in a container is the container itself, so a URL written for the host reaches
# nothing. Fail with the fix instead of a bare connection refused.
case "${DATABASE_URL:-}" in
  *://localhost[:/]* | *@localhost[:/]*)
    echo "oneshot-run: DATABASE_URL points at localhost, which is the container; use host.docker.internal: $DATABASE_URL" >&2
    exit 1
    ;;
esac

# A worker with no database skips its cycle and exits 0, which would make a misconfigured
# scheduler look healthy forever. Fail the cycle instead, so the one-off exits non-zero and
# the scheduler marks itself unhealthy.
if [ -z "${POSTGRES_URL:-}" ] && [ -z "${DATABASE_URL:-}" ]; then
  echo "oneshot-run: DATABASE_URL is not set; see deploy/docker/env/oneshot.env.example" >&2
  exit 1
fi

# The development stack bind-mounts the repository, so the container needs its own
# node_modules (the host's are built for the host platform). `npm ci` reconciles just the
# jobs workspace and never rewrites the mounted lockfile. The production image installs
# them at build time and leaves PM_ONESHOT_INSTALL unset.
if [ "$PM_ONESHOT_INSTALL" = "1" ]; then
  npm ci --workspace @practice-manager/jobs --omit=dev >/dev/null || exit 1
fi

exec npm run jobs:once -- "$@"
