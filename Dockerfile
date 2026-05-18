FROM oven/bun:1-slim

WORKDIR /app

COPY package.json ./
RUN bun install --production

COPY src ./src
COPY tsconfig.json ./

# Create audit directory with correct permissions
RUN mkdir -p /audit && chown bun:bun /audit

USER bun

ENV PORT=8765
ENV AUDIT_DIR=/audit

EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD curl -f http://localhost:8765/health || exit 1

CMD ["bun", "run", "src/index.ts"]
