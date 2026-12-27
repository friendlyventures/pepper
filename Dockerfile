# Build natively on the builder even when targeting amd64 from an Apple Silicon Mac.
FROM --platform=$BUILDPLATFORM rust:1.100-slim-trixie AS build
ARG TARGETARCH
ARG BUILDARCH
WORKDIR /build
RUN set -eu; \
    case "$TARGETARCH" in \
        amd64) arch=x86_64 ;; \
        arm64) arch=aarch64 ;; \
        *) echo "Unsupported target: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    echo "$arch-unknown-linux-gnu" > /target-triple; \
    if [ "$BUILDARCH" != "$TARGETARCH" ]; then \
        apt-get update; \
        apt-get install -y --no-install-recommends "gcc-$(echo "$arch" | tr _ -)-linux-gnu" "libc6-dev-$TARGETARCH-cross"; \
        rustup target add "$(cat /target-triple)"; \
    fi
ENV CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=x86_64-linux-gnu-gcc \
    CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
    CARGO_PROFILE_RELEASE_STRIP=symbols
COPY packages/relay-routing ./packages/relay-routing
WORKDIR /build/apps/node
COPY apps/node/Cargo.toml apps/node/Cargo.lock ./
COPY apps/node/src ./src
RUN --mount=type=cache,sharing=locked,target=/usr/local/cargo/registry \
    --mount=type=cache,sharing=locked,target=/build/apps/node/target \
    target="$(cat /target-triple)" && \
    cargo build --release --locked --target "$target" && \
    cp "target/$target/release/pepper-node" /pepper-node && \
    cp "target/$target/release/pepper-launcher" /pepper-launcher

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 pepper \
    && useradd --uid 10001 --gid 10001 --home-dir /data --no-create-home --shell /usr/sbin/nologin pepper \
    && install -d -m 0700 -o 10001 -g 10001 /data
COPY --from=build /pepper-node /usr/local/lib/pepper/pepper-node
COPY --from=build /pepper-launcher /usr/local/bin/pepper-node
COPY apps/setup/index.html apps/setup/app.js apps/setup/style.css apps/setup/mark.svg apps/setup/wordmark.svg \
     apps/setup/admin.html apps/setup/admin.js apps/setup/admin.css /setup/
# SQLite migrations may spill to disk even when the root filesystem is read-only.
ENV SQLITE_TMPDIR=/data
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/pepper-node"]
LABEL org.opencontainers.image.url="https://github.com/friendlyventures/pepper-node" \
      org.opencontainers.image.description="Self-hosted Pepper messaging node and private setup page"
STOPSIGNAL SIGINT
VOLUME /data
EXPOSE 8782
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --start-interval=2s \
    CMD ["curl", "--fail", "--silent", "--max-time", "4", "http://127.0.0.1:8781/healthz"]
CMD ["serve", "--data", "/data", "--iroh-devices", "--setup-ui=0.0.0.0:8782"]
