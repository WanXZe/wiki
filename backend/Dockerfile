FROM golang:1.24-alpine AS builder
WORKDIR /app
COPY go.mod go.sum* ./
RUN go mod download
COPY scripts ./scripts
COPY backend ./backend
COPY modules ./modules
RUN go run ./scripts/sync_modules.go
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /hub-server ./backend/cmd/server

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata git bash curl
WORKDIR /app
COPY --from=builder /hub-server /app/hub-server
EXPOSE 8080
CMD ["/app/hub-server"]
