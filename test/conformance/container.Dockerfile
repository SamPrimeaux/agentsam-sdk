# Build from a git archive staged at repo/ (see scripts/test-runtime-container.sh).
FROM golang:1.26.8-bookworm@sha256:dc9ad6c05acc7a88e5b71bde60a5fe3bd4b9f0db209011711b464107438a8107 AS go
FROM rust:1-bookworm@sha256:ee8a3230f0354f37138a93947f3e75893448215e160623e125340aa2da114b1d AS rust
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
RUN apt-get update && apt-get install -y --no-install-recommends git python3 build-essential ca-certificates pkg-config cmake && rm -rf /var/lib/apt/lists/*
COPY --from=go /usr/local/go /usr/local/go
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup
ENV PATH=/usr/local/go/bin:/usr/local/cargo/bin:$PATH CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup
ARG REVISION
LABEL org.opencontainers.image.revision=$REVISION purpose=conformance ephemeral=true
WORKDIR /proof
COPY repo/ /proof/
RUN cd apps/agentsam-go-worker/runtime && go mod download
RUN cd native/agentsam-machine && cargo fetch --locked
CMD ["sh","-ec","uname -a; git --version; go version; rustc --version; python3 --version; node --version; unset AGENTSAM_CONFORMANCE_SKIP; cargo test --locked --manifest-path native/agentsam-machine/Cargo.toml -p agentsam-machine-core --lib artifact_writer_tests; node --test test/conformance/git-runtime.test.mjs test/conformance/pty-spine.test.mjs"]
