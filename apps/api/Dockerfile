# syntax=docker/dockerfile:1
# Imagen del backend de Musix: API (FastAPI) + worker de audio + sidecar score-engine.
#
# UN solo Dockerfile para desarrollo y producción (antes había dos y divergían):
#   • target `prod` (por defecto): incluye sfizz_render (render SFZ), que se compila
#     desde fuente y tarda unos minutos la primera vez.
#   • target `dev`: igual pero sin sfizz, para builds rápidos (render.py detecta su
#     ausencia con shutil.which; el render SF2/MP3 con FluidSynth sí funciona).
#
# El contexto de build es la RAÍZ del repo (necesita apps/api, apps/score-engine y
# apps/web/alphatab-fork.tgz). Ver docker-compose.prod.yml / docker-compose.dev.yml.

# ── Etapa: compilar sfizz_render (motor SFZ) desde fuente ────────
# sfizz no está en apt; el tarball de release trae las dependencias vendorizadas.
# Compilamos solo el CLI sfizz_render (sin JACK/LV2/VST ni libsndfile).
FROM python:3.12-slim AS sfizz-builder
ARG SFIZZ_VERSION=1.2.3
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates cmake g++ make \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
RUN curl -fsSL -o sfizz.tar.gz "https://github.com/sfztools/sfizz/releases/download/${SFIZZ_VERSION}/sfizz-${SFIZZ_VERSION}.tar.gz" \
    && tar xzf sfizz.tar.gz
WORKDIR /build/sfizz-${SFIZZ_VERSION}
RUN cmake -B build -DCMAKE_BUILD_TYPE=Release \
        -DSFIZZ_JACK=OFF -DSFIZZ_LV2=OFF -DSFIZZ_VST=OFF \
        -DSFIZZ_RENDER=ON -DSFIZZ_USE_SNDFILE=OFF \
        -DSFIZZ_TESTS=OFF -DSFIZZ_DEMOS=OFF -DSFIZZ_DEVTOOLS=OFF \
    && cmake --build build --target sfizz_render -j"$(nproc)" \
    && cp build/library/bin/sfizz_render /usr/local/bin/sfizz_render

# ── Etapa: sidecar score-engine (Node + fork de AlphaTab) ────────
FROM node:20-bookworm-slim AS score-engine
WORKDIR /score-engine
COPY apps/score-engine/package.json ./package.json
# El sidecar depende del fork de AlphaTab empaquetado en la web.
COPY apps/web/alphatab-fork.tgz /tmp/alphatab-fork.tgz
RUN sed -i 's#file:../web/alphatab-fork.tgz#file:/tmp/alphatab-fork.tgz#' package.json \
    && npm install --omit=dev --no-audit --no-fund
COPY apps/score-engine/src ./src

# ── Etapa: base común (Python + Node runtime + sidecar + engines) ─
FROM python:3.12-slim AS base

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    SCORE_ENGINE_DIR=/score-engine \
    NODE_BIN=node

WORKDIR /app

# Render de audio (SF2/MP3): FluidSynth + ffmpeg. libsndfile1: lectura de audio
# para librosa/soundfile.
RUN apt-get update \
    && apt-get install -y --no-install-recommends fluidsynth ffmpeg libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

# Runtime de Node + el sidecar ya construido.
COPY --from=score-engine /usr/local/bin/node /usr/local/bin/node
COPY --from=score-engine /score-engine /score-engine

# Dependencias Python en una capa cacheable. Se leen de pyproject.toml, así no
# hace falta un paquete "stub" cuya lista de subpaquetes haya que mantener a mano
# (esa lista se quedó atrás al añadir app/audio y rompió el build).
COPY apps/api/pyproject.toml ./
RUN pip install --upgrade pip \
    && python -c "import subprocess, sys, tomllib; deps = tomllib.load(open('pyproject.toml', 'rb'))['project']['dependencies']; subprocess.check_call([sys.executable, '-m', 'pip', 'install', *deps])"

# Las capas pesadas de engines van ANTES de copiar el código: un cambio en app/
# no las invalida.
#
# Engines de ANÁLISIS (CPU) + yt-dlp (ingesta desde YouTube). librosa + matplotlib
# (espectrograma) son fiables vía pip. Essentia depende de wheels que no siempre
# existen para la plataforma: se intenta y, si falla, el engine queda "no disponible".
ARG INSTALL_AUDIO_ANALYSIS=true
RUN if [ "$INSTALL_AUDIO_ANALYSIS" = "true" ]; then \
        pip install yt-dlp librosa matplotlib soundfile \
        && (pip install essentia || echo "essentia no disponible en esta plataforma; engine deshabilitado"); \
    else echo "análisis de audio no instalado (INSTALL_AUDIO_ANALYSIS=false)"; fi

# Engines de SEPARACIÓN, opcionales y PESADOS (demucs arrastra torch, ~GBs).
# Sin instalar, los engines aparecen como "no disponible" en el catálogo.
ARG INSTALL_SEPARATION=false
RUN if [ "$INSTALL_SEPARATION" = "true" ]; then \
        pip install demucs "audio-separator[cpu]"; \
    else echo "separación no instalada (INSTALL_SEPARATION=false)"; fi

# Engines de TRANSCRIPCIÓN mp3→MIDI. Basic Pitch (CPU) con backend ONNX: ligero
# (~60 MB, sin TensorFlow) y rápido. Su metadata exige TensorFlow < 2.15.1, que no
# existe para Python 3.12, y pip retrocedería a la 0.3.0 (que compila numpy 1.23 y
# falla); por eso se instala sin dependencias y se añaden a mano las que usa en
# tiempo de ejecución. resampy < 0.4.3 importa pkg_resources (setuptools < 81).
ARG INSTALL_TRANSCRIPTION=false
RUN if [ "$INSTALL_TRANSCRIPTION" = "true" ]; then \
        pip install --no-deps "basic-pitch==0.4.0" \
        && pip install onnxruntime mir_eval pretty_midi "resampy<0.4.3" "setuptools<81" librosa \
        && python -c "from basic_pitch import ICASSP_2022_MODEL_PATH as m; assert str(m).endswith('.onnx'), m"; \
    else echo "transcripción no instalada (INSTALL_TRANSCRIPTION=false)"; fi

# Código de la aplicación (solo el paquete; las dependencias ya están).
COPY apps/api/app ./app
RUN pip install --no-deps .

# Sin root (S16): la app corre como `musix`. El entrypoint arranca como root solo
# para ajustar el propietario de los volúmenes y suelta los privilegios. Las
# cachés de numba (librosa), matplotlib y yt-dlp van a sitios escribibles.
RUN useradd --system --uid 10001 --user-group --create-home --home-dir /home/musix musix \
    && mkdir -p /data/files /soundbanks \
    && chown -R musix:musix /data /soundbanks
ENV HOME=/home/musix \
    NUMBA_CACHE_DIR=/tmp/numba-cache \
    MPLCONFIGDIR=/tmp/matplotlib
COPY apps/api/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

EXPOSE 8000
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]

# ── Target dev: sin sfizz (build rápido) ─────────────────────────
FROM base AS dev

# ── Target prod (por defecto): con sfizz_render ──────────────────
FROM base AS prod
COPY --from=sfizz-builder /usr/local/bin/sfizz_render /usr/local/bin/sfizz_render
