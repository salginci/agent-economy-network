#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Runs every check on Linux, in a disposable Ubuntu container that has its own Docker daemon, against the
# last commit. It needs Docker and network access. The container is privileged (a Docker daemon needs
# that); it mounts this repository read-only and is removed afterwards. Allow about 8 GB of free disk.
set -euo pipefail
cd "$(dirname "$0")/.."
docker build -q -t aen-linux-check scripts/linux >/dev/null
trap 'docker rmi aen-linux-check >/dev/null 2>&1 || true' EXIT
docker run --rm --privileged -v /var/lib/docker -v "$PWD:/src:ro" aen-linux-check bash /src/scripts/linux/run.sh
