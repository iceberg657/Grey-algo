# syntax=docker/dockerfile:1

FROM golang:1.23-alpine AS builder

WORKDIR /src

RUN apk add --no-cache ca-certificates git

COPY go.mod go.sum ./
COPY third_party ./third_party
RUN go mod download

COPY . .

RUN mkdir -p /out-data && chown -R 65532:65532 /out-data

ARG TARGETOS=linux
ARG TARGETARCH=amd64
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -trimpath -ldflags="-s -w" -o /out/mt5-connector .

# Distroless static includes /etc/ssl/certs/ca-certificates.crt (required for MT5 TLS verification)
# and runs as non-root UID 65532.
FROM gcr.io/distroless/static-debian12:nonroot

WORKDIR /app

COPY --from=builder /out/mt5-connector /app/mt5-connector
COPY --from=builder --chown=65532:65532 /out-data /data

ENV MT5_CONNECTOR_HOST=0.0.0.0
ENV MT5_SESSION_STATE_FILE=/data/mt5-sessions.enc.json
ENV NODE_ENV=production

EXPOSE 8085

ENTRYPOINT ["/app/mt5-connector"]
