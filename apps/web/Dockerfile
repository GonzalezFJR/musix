# ── Build ────────────────────────────────────────────────────────
FROM node:20-alpine AS build
WORKDIR /app
# El tarball del fork de AlphaTab debe estar presente antes del install
# (dependencia file:alphatab-fork.tgz en package.json). `npm ci` instala
# exactamente el lockfile (builds reproducibles) y falla si no cuadra con el
# package.json o con el .tgz: tras regenerar el fork, build-alphatab-fork.sh
# actualiza el lock.
COPY package.json package-lock.json alphatab-fork.tgz ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ── Serve ────────────────────────────────────────────────────────
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
