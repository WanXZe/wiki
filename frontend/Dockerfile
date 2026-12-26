FROM golang:1.24-alpine AS syncer
WORKDIR /workspace
COPY scripts ./scripts
COPY modules ./modules
RUN go run ./scripts/sync_modules.go

FROM node:22-alpine AS builder
WORKDIR /workspace
COPY frontend/package.json frontend/package-lock.json* ./frontend/
RUN cd frontend && (npm ci || npm install)
COPY modules ./modules
COPY frontend ./frontend
COPY --from=syncer /workspace/frontend/src/generated ./frontend/src/generated
ARG NEXT_PUBLIC_API_BASE=http://localhost:8080
ENV NEXT_PUBLIC_API_BASE=$NEXT_PUBLIC_API_BASE
RUN cd frontend && npx next build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3001
COPY --from=builder /workspace/frontend/.next/standalone ./
COPY --from=builder /workspace/frontend/.next/static ./.next/static
EXPOSE 3001
CMD ["node", "server.js"]
