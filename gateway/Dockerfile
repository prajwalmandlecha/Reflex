FROM golang:1.26.5-alpine AS builder

WORKDIR /app

# Cache dependencies
COPY go.mod go.sum ./
RUN go mod download

# Build gateway
COPY . .
RUN CGO_ENABLED=0 go build -o /gateway ./cmd/gateway

# Runtime
FROM alpine:3.21

RUN apk add --no-cache ca-certificates \
    && adduser -D -u 10001 app

COPY --from=builder /gateway /gateway

USER app

EXPOSE 8080 9090

ENTRYPOINT ["/gateway"]
