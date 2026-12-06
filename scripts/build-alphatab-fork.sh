#!/usr/bin/env bash
# Compila el fork de AlphaTab (TS) y lo empaqueta para que lo consuma apps/web.
# Uso: ./scripts/build-alphatab-fork.sh   (luego: docker compose up -d --build web)
set -euo pipefail
cd "$(dirname "$0")/.."

FORK_ROOT="vendor/alphatab"
FORK_PKG="$FORK_ROOT/packages/alphatab"

if [ ! -d "$FORK_ROOT/node_modules" ]; then
  echo "▶ Instalando dependencias del fork (primera vez)…"
  ( cd "$FORK_ROOT" && npm install )
fi

echo "▶ Compilando el fork (genera dist desde la fuente TS)…"
( cd "$FORK_ROOT" && npm run build )

echo "▶ Empaquetando…"
( cd "$FORK_PKG" && rm -f coderline-alphatab-*.tgz && npm pack --ignore-scripts )

cp "$FORK_PKG"/coderline-alphatab-*.tgz apps/web/alphatab-fork.tgz

# El lockfile guarda el hash del .tgz: sin actualizarlo, `npm ci` (CI y la imagen
# de la web) fallaría. Lo mismo para el sidecar, que consume el mismo .tgz.
# npm no recalcula el hash de un file:.tgz que ya está en el lockfile (y reinstala el
# viejo desde su caché), así que se escribe a mano y se reinstala el paquete.
echo "▶ Actualizando los lockfiles…"
INTEGRITY="sha512-$(openssl dgst -sha512 -binary apps/web/alphatab-fork.tgz | base64 | tr -d '\n')"
for dir in apps/web apps/score-engine; do
  python3 - "$dir/package-lock.json" "$INTEGRITY" <<'PY'
import json, sys
path, new = sys.argv[1], sys.argv[2]
text = open(path).read()
for key, pkg in json.loads(text)["packages"].items():
    if key.endswith("node_modules/@coderline/alphatab") and pkg.get("integrity"):
        text = text.replace(pkg["integrity"], new)
open(path, "w").write(text)
PY
  ( cd "$dir" && rm -rf node_modules/@coderline/alphatab && npm install --no-audit --no-fund )
done
echo "✓ Listo → apps/web/alphatab-fork.tgz (commitea también los package-lock.json)"
echo "  Reconstruye la web:  docker compose up -d --build web"
