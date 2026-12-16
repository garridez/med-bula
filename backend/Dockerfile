# =====================================================================
# Backend — AdonisJS v6
# =====================================================================

# ---------------- Build stage ----------------
FROM node:22-alpine AS builder

WORKDIR /app

# Install deps (incl. dev — needed for build)
COPY package*.json ./
# Strip UTF-8 BOM se algum editor Windows salvou o arquivo com bom.
# Node.js recusa parsear JSON com BOM e cospe "Invalid package config".
RUN sed -i '1s/^\xEF\xBB\xBF//' package.json && \
    npm install

# Copy source and build
COPY . .
RUN node ace build

# ---------------- Runtime stage ----------------
FROM node:22-alpine AS runner

ENV NODE_ENV=production
WORKDIR /app

# tini for proper signal handling (Ctrl+C, SIGTERM from Coolify)
RUN apk add --no-cache tini wget

# CAs da Amazon RDS/Aurora. São privadas da AWS (não vêm no Node), e o
# Aurora só aceita conexão com TLS. O backend valida o certificado do
# banco contra este arquivo quando DB_SSL=true (app/utils/db_ssl.ts).
# Em dev (DB_SSL ausente) o arquivo fica aqui sem uso.
RUN wget -q -O /etc/ssl/rds-global-bundle.pem \
      https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem && \
    test "$(grep -c 'BEGIN CERTIFICATE' /etc/ssl/rds-global-bundle.pem)" -gt 10
ENV DB_SSL_CA=/etc/ssl/rds-global-bundle.pem

# Copy built app + entrypoint + scraper data
COPY --from=builder /app/build /app/
COPY --from=builder /app/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# Só os dois JSONs que o comando medications:import realmente lê.
# A pasta data/ inteira tem ~87MB por causa dos .bak/.report do scraper.
COPY --from=builder /app/scripts/cliquerx-scraper/data/medications.json \
                    /app/scripts/cliquerx-scraper/data/posologies.json \
                    /app/scripts/cliquerx-scraper/data/

# Strip BOM defensivo
RUN find /app -maxdepth 3 -name '*.json' -type f \
    -exec sed -i '1s/^\xEF\xBB\xBF//' {} \;

# Install only production deps
RUN npm install --omit=dev --ignore-scripts && \
    npm cache clean --force && \
    sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh && \
    chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 3333

ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
