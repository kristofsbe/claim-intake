# One image for the demo: API server + built web app + OCR tools.
FROM node:26-trixie-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-nld tesseract-ocr-fra tesseract-ocr-eng \
    poppler-utils imagemagick ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@12.26.0 --silent
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/domain/package.json packages/domain/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY packages/evals/package.json packages/evals/
COPY packages/generator/package.json packages/generator/
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm --filter @claim-intake/web build

FROM base AS app
ENV NODE_ENV=production PORT=8200 LLM_MODE=replay DEMO_MODE=true
COPY --from=build /app /app
EXPOSE 8200
CMD ["node", "packages/server/src/main.ts"]
