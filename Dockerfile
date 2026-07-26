# Node 24 исполняет TypeScript напрямую — сборки нет, транспайлера в образе нет.
FROM node:24-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src

CMD ["node", "src/main.ts", "--loop"]
