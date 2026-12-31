FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY server ./server
COPY web ./web
RUN npm run build

# Plain JavaScript throughout, so one build serves every kind of processor.
FROM --platform=$BUILDPLATFORM node:24-alpine AS modules
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-alpine
# Joins MP3s into M4Bs.
RUN apk add --no-cache ffmpeg
WORKDIR /app
ENV NODE_ENV=production PORT=8788 DATA_DIR=/data DOWNLOADS_DIR=/downloads BOOK_DOCK_DIR=/book-dock PUID=1000 PGID=1000
COPY --from=modules /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY --from=web /app/web/dist ./web/dist
EXPOSE 8788
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -q -T 4 -O /dev/null "http://127.0.0.1:${PORT}/api/health"
CMD ["node", "--disable-warning=ExperimentalWarning", "server/start.ts"]
