# syntax=docker/dockerfile:1
#
# The Backrow server, with the room's page and the extension built in, for
# one Fly Machine with a volume at /data. fly.toml describes the machine.
# Build from the repository root.

FROM golang:1.27-trixie AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY *.go ./
COPY web/ web/
COPY extension/ extension/
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/backrow .

# Static, with CA certificates for looking up titles and the TURN key. It runs
# as root because Fly mounts the volume as root.
FROM gcr.io/distroless/static-debian12
COPY --from=build /out/backrow /backrow
# Listen on every interface, or Fly's proxy can't reach the server.
ENV BACKROW_ADDR=:8080 \
    BACKROW_DATA=/data/backrow.json
EXPOSE 8080
ENTRYPOINT ["/backrow"]
