#!/usr/bin/env bash
# Free laptop resources used by Docker / Finzera stack.
# Run from repo root:  bash scripts/docker-relief.sh
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> Stopping Finzera compose stack (keeps DB volumes)..."
if docker info >/dev/null 2>&1; then
  docker compose down
  echo "==> Removing unused containers/networks/dangling images..."
  docker system prune -f
  echo
  echo "==> Current Docker disk use:"
  docker system df
  echo
  echo "Optional (more aggressive — deletes ALL unused images, not just dangling):"
  echo "  docker image prune -a -f"
  echo "Optional (wipe Finzera DB/Redis/RabbitMQ volumes too):"
  echo "  docker compose down -v"
else
  echo "Docker daemon is not running (good for RAM)."
  echo "Start it only when you need infra:"
  echo "  sudo systemctl start docker"
  echo "  docker compose up -d"
fi

echo
echo "==> To keep Docker off and free RAM:"
echo "  sudo systemctl stop docker"
echo "  # optional: also stop containerd"
echo "  sudo systemctl stop containerd"
echo
echo "Done."
