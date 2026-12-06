#!/bin/sh
set -eu

# Render mounts persistent disks as a fresh filesystem, commonly owned by root.
# This tiny entrypoint runs only long enough to make the state directory
# writable by the unprivileged application user, then drops privileges.
if [ "$(id -u)" = "0" ]; then
  mkdir -p /app/data
  chown -R node:node /app/data
  exec su-exec node "$@"
fi

exec "$@"
