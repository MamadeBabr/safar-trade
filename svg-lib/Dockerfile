FROM oven/bun:1-slim

# Crisp sans-serif fonts for @resvg/resvg-js on Linux (matches src/raster.ts candidates)
RUN apt-get update \
  && apt-get install -y --no-install-recommends fonts-liberation \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY tsconfig.json ./
COPY src ./src

ENV HOST=0.0.0.0
ENV PORT=5005

USER bun
EXPOSE 5005

CMD ["bun", "run", "src/server.ts"]
