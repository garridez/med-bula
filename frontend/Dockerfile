# =====================================================================
# Frontend · Nuxt 3 (SSR via Nitro)
# =====================================================================

# ---------------- med.bula para Windows (instalador) ----------------
# Estágio próprio: só refaz quando local/ ou a imagem do Node mudam.
# Sem internet para baixar o node.exe, sai sem o .exe e o build segue
# (a página mostra "instalador indisponível"). claude/medbula-local-windows.md
FROM node:22-alpine AS instalador

WORKDIR /i
RUN npm install --no-save --no-audit --no-fund postject@1.0.0-alpha.6
COPY local/ ./local/
RUN mkdir -p /i/saida && node local/construir.mjs /i/saida

# ---------------- Build stage ----------------
FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm install

COPY . .
RUN npm run build

# ---------------- Runtime stage ----------------
FROM node:22-alpine AS runner

ENV NODE_ENV=production
ENV NITRO_PORT=3000
ENV NITRO_HOST=0.0.0.0

WORKDIR /app

RUN apk add --no-cache tini wget

# .output is self-contained (Nitro bundles deps)
COPY --from=builder /app/.output /app/.output
# Servido por server/routes/baixar/[arquivo].get.ts
COPY --from=instalador /i/saida/ /app/instalador/

EXPOSE 3000

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", ".output/server/index.mjs"]