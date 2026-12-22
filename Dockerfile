# Stage 1: production dependencies, without files that are never loaded at runtime
FROM node:22-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
# Native modules ship prebuilt binaries; skipping scripts also skips husky.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
  && find node_modules -type f \( -name '*.map' -o -name '*.ts' -o -name '*.mts' -o -name '*.cts' -o -name '*.md' \) -delete \
  && find node_modules -type d -path '*/prebuilds/*' -prune ! -name 'linux-*' -exec rm -rf {} + \
  && rm -rf node_modules/@types node_modules/typescript node_modules/typeorm/browser \
    node_modules/date-fns/cdn* node_modules/date-fns/locale/cdn* \
    node_modules/rxjs/src node_modules/rxjs/dist/bundles node_modules/rxjs/dist/esm node_modules/rxjs/dist/esm5 \
    node_modules/stellar-sdk/dist node_modules/@stellar/stellar-sdk/dist node_modules/@stellar/stellar-base/dist

# Stage 2: compile the app and, separately, the migrations (main.ts does not import them)
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npx tsc --outDir migrations --rootDir src --module commonjs --target ES2020 \
    --esModuleInterop --skipLibCheck --experimentalDecorators --emitDecoratorMetadata \
    src/config/typeorm.config.ts src/database/migrations/[0-9]*.ts
RUN npm run build

# Stage 3: runtime with only the Node.js binary, no npm
FROM alpine:3.22 AS production
WORKDIR /app

RUN apk add --no-cache nodejs \
  && addgroup -g 1001 -S nodejs && adduser -S nestjs -u 1001 -G nodejs \
  && chown nestjs:nodejs /app

COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/migrations ./migrations
COPY --from=build /app/dist ./dist
COPY package.json ./

USER nestjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/v1/health', (r) => { if (r.statusCode !== 200) throw new Error(r.statusCode) })"

CMD ["sh", "-c", "node node_modules/typeorm/cli.js migration:run -d migrations/config/typeorm.config.js && exec node dist/main.js"]
