# syntax=docker/dockerfile:1
FROM golang:1.26.8-bookworm AS build
WORKDIR /src
COPY runtime/go.mod ./
COPY runtime/ ./
COPY package.json /src/package.json
ARG TARGETARCH
RUN ARCH="${TARGETARCH:-amd64}" \
    && PACKAGE="$(awk -F'"' '/"name":/ {print $4; exit}' package.json)" \
    && VERSION="$(awk -F'"' '/"version":/ {print $4; exit}' package.json)" \
    && test -n "$PACKAGE" && test -n "$VERSION" \
    && HEALTH=github.com/inneranimalmedia/agentsam-go-worker/internal/health \
    && BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    && CGO_ENABLED=0 GOOS=linux GOARCH="$ARCH" go build -trimpath \
      -ldflags="-s -w -X ${HEALTH}.BuildPackage=${PACKAGE} -X ${HEALTH}.BuildVersion=${VERSION} -X ${HEALTH}.BuildTime=${BUILT_AT}" \
      -o /out/agentsam-go-worker ./cmd/server

FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /
COPY --from=build /out/agentsam-go-worker /agentsam-go-worker
ENV PORT=8080
ENV AGENTSAM_TARGET=cloudflare
EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/agentsam-go-worker"]
