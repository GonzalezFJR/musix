#!/bin/sh
# Arranca la API o el worker sin privilegios (S16). Empieza como root solo para
# dejar los volúmenes en manos del usuario `musix` (los creados antes de este
# cambio son de root) y luego suelta root con setpriv antes de ejecutar nada más.
set -e
if [ "$(id -u)" = "0" ]; then
    for dir in /data /soundbanks; do
        mkdir -p "$dir"
        # Solo si hace falta: recorrer los soundbanks en cada arranque no sale gratis.
        if [ "$(stat -c %U "$dir")" != "musix" ] || [ -n "$(find "$dir" ! -user musix -print -quit)" ]; then
            chown -R musix:musix "$dir"
        fi
    done
    exec setpriv --reuid=musix --regid=musix --init-groups "$@"
fi
exec "$@"
