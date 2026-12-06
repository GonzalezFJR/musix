#!/usr/bin/env bash
# Re-deploy de Musix en minibox: git pull + rebuild + up + health-check.
#
#   cd ~/musix && ./scripts/deploy.sh             # desplegar lo último de main
#   cd ~/musix && ./scripts/deploy.sh --rollback  # volver a las imágenes anteriores
#
# Antes de construir, las imágenes que están corriendo se etiquetan como
# `:previous`; `--rollback` las vuelve a poner en marcha sin construir nada (un
# minuto, sin tocar la red). Ojo: no deshace el `git pull` ni los datos; para que
# el siguiente despliegue no vuelva a traer el fallo, revierte el commit en main.
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE="docker compose -f docker-compose.prod.yml"
IMAGES=(musix-api musix-web)

wait_healthy() {
  echo "▶ esperando health…"
  for i in $(seq 1 20); do
    if curl -sf http://localhost:8088/api/health >/dev/null; then
      echo "✓ API healthy"
      return 0
    fi
    sleep 3
  done
  echo "✗ la API no respondió a /api/health"
  $COMPOSE logs --tail=30 api
  return 1
}

if [ "${1:-}" = "--rollback" ]; then
  for img in "${IMAGES[@]}"; do
    docker image inspect "$img:previous" >/dev/null 2>&1 || { echo "✗ no hay $img:previous"; exit 1; }
  done
  echo "▶ volviendo a las imágenes anteriores ($(cat .deploy-previous 2>/dev/null || echo '?'))…"
  for img in "${IMAGES[@]}"; do docker tag "$img:previous" "$img:latest"; done
  $COMPOSE up -d --no-build
  wait_healthy
  echo "✓ Rollback hecho. Revierte el commit en main antes del próximo despliegue."
  exit 0
fi

echo "▶ git pull…"
before=$(git rev-parse HEAD)
git pull --ff-only

# Las imágenes que corren ahora pasan a ser la vuelta atrás.
for img in "${IMAGES[@]}"; do
  if docker image inspect "$img:latest" >/dev/null 2>&1; then
    docker tag "$img:latest" "$img:previous"
  fi
done
echo "$before" > .deploy-previous

echo "▶ build + up…"
$COMPOSE up -d --build

# Caddy monta su Caddyfile como fichero: tras un pull sigue viendo el antiguo
# (otro inodo) y `up -d` no lo recrea. Si cambió, se reinicia.
if ! git diff --quiet "$before" HEAD -- Caddyfile.prod; then
  echo "▶ Caddyfile.prod cambió: reiniciando caddy…"
  $COMPOSE restart caddy
fi

if ! wait_healthy; then
  echo "  Para volver a la versión anterior: ./scripts/deploy.sh --rollback"
  exit 1
fi

# Capas huérfanas de builds anteriores (las :previous se conservan). Sin esto el
# disco de minibox se va llenando en cada despliegue.
docker image prune -f >/dev/null || true

echo "✓ Despliegue OK ($(git rev-parse --short HEAD); vuelta atrás: ./scripts/deploy.sh --rollback)"
$COMPOSE ps
echo "  Público: https://mu6.es   ·   logs: $COMPOSE logs -f api"
