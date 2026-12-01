FROM docker.io/library/node:22-bookworm-slim AS runtime

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY media ./media

RUN mkdir -p /data

CMD ["node", "--no-warnings=ExperimentalWarning", "src/app.js"]
