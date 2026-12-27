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
COPY apps/node/tests ./tests
COPY apps/node/tests/snapshot/harness.rs ./tests/owner.rs
RUN --mount=type=cache,sharing=locked,target=/usr/local/cargo/registry \
    --mount=type=cache,sharing=locked,target=/build/apps/node/target \
    target="$(cat /target-triple)" && \
    cargo test --locked --no-run --release --target "$target" --test owner \
        --message-format=json-render-diagnostics > /artifacts.jsonl && \
    test_bin="$(sed -n '/"reason":"compiler-artifact".*"name":"owner"/s/.*"executable":"\([^"]*\)".*/\1/p' /artifacts.jsonl)" && \
    test -x "$test_bin" && install -m0755 "$test_bin" /bot-pilot
FROM scratch
COPY --from=build /bot-pilot /
COPY --chmod=0755 apps/node/tests/snapshot/run.sh /
