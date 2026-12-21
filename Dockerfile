FROM oven/bun:1

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY . .

ENV HOST=0.0.0.0
CMD ["bun", "run", "start"]
