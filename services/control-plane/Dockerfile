# CPU image only. This Dockerfile never builds or replaces the GPU renderer.
# Build the pinned instrument engine against the same Debian ABI as the runner.
# Host-built qualification binaries are not copied into the production image.
FROM debian:bookworm-slim AS sfizz-builder
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake pkg-config curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /sfizz
RUN curl --fail --location --retry 2 -o source.tar.gz https://github.com/sfztools/sfizz/releases/download/1.2.3/sfizz-1.2.3.tar.gz \
    && echo 'a9339eac7620d7f0f6b44bdfe860680fab73e66efad4b5f15b21198dd9436822  source.tar.gz' | sha256sum -c - \
    && mkdir source && tar -xzf source.tar.gz -C source --strip-components=1
RUN cmake -S source -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/opt/sfizz \
      -DSFIZZ_SHARED=ON -DSFIZZ_JACK=OFF -DSFIZZ_RENDER=OFF -DSFIZZ_TESTS=OFF \
      -DSFIZZ_BENCHMARKS=OFF -DSFIZZ_DEMOS=OFF -DSFIZZ_USE_SNDFILE=OFF \
    && cmake --build build --parallel 2 \
    && cmake --install build
RUN mkdir -p /opt/sfizz/share/source && cp source.tar.gz /opt/sfizz/share/source/sfizz-1.2.3.tar.gz \
    && cp source/LICENSE source/AUTHORS.md /opt/sfizz/share/source/

# Optional vendor tests belong only to the explicitly selected diagnostic target.
FROM sfizz-builder AS sfizz-diagnostics
RUN cmake -S source -B build -DSFIZZ_TESTS=ON \
    && cmake --build build --parallel 2 \
    && (cd source && ../build/library/bin/sfizz_tests)

# Preserve the existing four-stem source pin and add only the reviewed upstream
# six-stem Demucs backport. Host validation binaries are not production artifacts.
# GCC 13 is required upstream; static compiler runtimes keep the bookworm ABI.
# This stage installs/compiles only. No synthetic audio suite or inference runs.
FROM gcc:13-bookworm AS stem-builder
RUN apt-get update && apt-get install -y --no-install-recommends cmake git curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /stem-source
RUN git init . && git remote add origin https://github.com/0xShug0/audio.cpp.git \
    && git fetch --depth 1 origin f2b4937306daa25f5c78520f3c626ed31495a37a \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = f2b4937306daa25f5c78520f3c626ed31495a37a
COPY native-patches/htdemucs-six-stems /opt/service-road-stem-patches
RUN echo '8913dd3d94c188f46e6e98d2eb74bb4a940882988079ce278958aec0e4a25faf  /opt/service-road-stem-patches/pr-694.patch' | sha256sum -c - \
    && git apply --check /opt/service-road-stem-patches/pr-694.patch \
    && git apply /opt/service-road-stem-patches/pr-694.patch \
    && git diff --check
# The sole submodule is an optional server frontend, not a CLI dependency.
# Keep it uninitialized rather than acquiring an unused SSH-only package.
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DAUDIOCPP_VERSION=0.8.1-serviceroad-stems-six \
      -DAUDIOCPP_MODEL_SET=custom -DAUDIOCPP_MODELS=htdemucs -DAUDIOCPP_DEPLOYMENT_BUILD=ON \
      -DAUDIOCPP_BUILD_SERVER_FRONTENDS=OFF \
      -DENGINE_ENABLE_CUDA=OFF -DENGINE_ENABLE_METAL=OFF -DENGINE_ENABLE_VULKAN=OFF \
      -DENGINE_ENABLE_NATIVE_CPU=OFF -DENGINE_BUILD_TESTS=OFF -DENGINE_BUILD_EXTENDED_TESTS=OFF \
      -DENGINE_BUILD_MODEL_TESTS=OFF -DCMAKE_EXE_LINKER_FLAGS="-static-libstdc++ -static-libgcc" \
    && cmake --build build --target audiocpp_cli --parallel 2
RUN mkdir -p /opt/service-road-stems/bin /opt/service-road-stems/models /opt/service-road-stems/source \
    && cp build/bin/audiocpp_cli /opt/service-road-stems/bin/ \
    && cp LICENSE /opt/service-road-stems/source/LICENSE-audio.cpp \
    && cp /opt/service-road-stem-patches/LICENSE-Demucs /opt/service-road-stems/source/LICENSE-Demucs \
    && git rev-parse HEAD > /opt/service-road-stems/source/commit.txt \
    && sha256sum /opt/service-road-stem-patches/pr-694.patch | cut -d ' ' -f 1 > /opt/service-road-stems/source/htdemucs-six.patch.sha256 \
    && cp /opt/service-road-stem-patches/pr-694.patch /opt/service-road-stems/source/htdemucs-six.patch \
    && cp /opt/service-road-stem-patches/PROVENANCE.json /opt/service-road-stems/source/htdemucs-six-provenance.json \
    && git submodule status --recursive > /opt/service-road-stems/source/submodules.txt \
    && curl --fail --location --retry 2 --max-time 300 -o /opt/service-road-stems/models/htdemucs-f16.gguf \
      https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/83c5d96c03023ff5a7712570d057ce26c8769f98/HTDemucs-GGUF/htdemucs-f16.gguf \
    && echo 'f8c54ba35df95aafea7881eac214b58ec18a73cbcb6ff5a90f4b762631a286b6  /opt/service-road-stems/models/htdemucs-f16.gguf' | sha256sum -c - \
    && test "$(stat -c %s /opt/service-road-stems/models/htdemucs-f16.gguf)" = 84059168 \
    && curl --fail --location --retry 2 --max-time 300 -o /opt/service-road-stems/models/htdemucs-6stems-f16.gguf \
      https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/936a892d28bfbb7ccd67da8b4243b3bcf598ae28/HTDemucs-6stems-GGUF/htdemucs-6stems-f16.gguf \
    && echo '1db9bd58af6995d8caab209c99f5a284212e5bd0654fbfd7e50ce1d5ac140ba9  /opt/service-road-stems/models/htdemucs-6stems-f16.gguf' | sha256sum -c - \
    && test "$(stat -c %s /opt/service-road-stems/models/htdemucs-6stems-f16.gguf)" = 54919200

FROM python:3.12.12-slim-bookworm AS python-runtime
# Historical stock bundle packaging is isolated in Dockerfile.legacy-instrument-assets.

FROM node:22.22.0-bookworm-slim AS runner
# librosa 1.0.0 requires Python >=3.12; Debian bookworm system Python is 3.11.
COPY --from=python-runtime /usr/local /usr/local
COPY --from=sfizz-builder /opt/sfizz /opt/service-road-performers
COPY --from=stem-builder /opt/service-road-stems /opt/service-road-stems
WORKDIR /app
# The build preparer binds this to the verified release commit. Every new
# application release refreshes the runtime CA layer and its TLS gates.
ARG SECURITY_BUILD_NONCE
RUN test -n "$SECURITY_BUILD_NONCE" && apt-get update && apt-get install -y --no-install-recommends ffmpeg util-linux libsndfile1 libgomp1 ca-certificates libbz2-1.0 libexpat1 libffi8 liblzma5 libsqlite3-0 libuuid1 libgdbm6 libncursesw6 libreadline8 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' ca-certificates)" ge '20250419~deb12u2' \
    && rm -rf /var/lib/apt/lists/* && ldconfig
RUN npm install -g pnpm@11.19.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile
COPY scripts/requirements-reference-analysis.txt scripts/requirements-reference-analysis.lock ./scripts/
RUN python3 -m venv /opt/reference-analysis \
    && /opt/reference-analysis/bin/pip install --no-cache-dir --require-hashes --only-binary=:all: -r scripts/requirements-reference-analysis.lock
# Keep the exact deployed security wheel pins; no other analysis dependency moves.
COPY scripts/security/emudhra-2026-10/security-requirements.txt /tmp/emudhra-security-requirements.txt
RUN PIP_CERT=/etc/ssl/certs/ca-certificates.crt \
    /opt/reference-analysis/bin/python -m pip install \
      --no-cache-dir --no-deps --require-hashes --only-binary=:all: \
      -r /tmp/emudhra-security-requirements.txt \
    && /opt/reference-analysis/bin/python -m pip check \
    && rm /tmp/emudhra-security-requirements.txt
# This directory is outside /app's ESM package scope, preserving the exact
# supplied CommonJS verifier bytes and the same runtime-user checks.
COPY scripts/security/emudhra-2026-10/verify-tls.js scripts/security/emudhra-2026-10/verify-tls.py /opt/service-road-security/
COPY src ./src
COPY sql ./sql
COPY scripts ./scripts
COPY tools ./tools
COPY openapi.yaml ./
# No existing image or deployment NODE_OPTIONS flags are replaced. If a future
# release adds required flags, retain them alongside --use-openssl-ca.
ENV NODE_OPTIONS="--use-openssl-ca" \
    SSL_CERT_FILE="/etc/ssl/certs/ca-certificates.crt" \
    REQUESTS_CA_BUNDLE="/etc/ssl/certs/ca-certificates.crt" \
    PIP_CERT="/etc/ssl/certs/ca-certificates.crt"
ENV NODE_ENV=production \
    CONTROL_REFERENCE_ANALYSIS_PYTHON=/opt/reference-analysis/bin/python \
    CONTROL_SFIZZ_LIBRARY_PATH=/opt/service-road-performers/lib/libsfizz.so.1.2.3
# Assembly is required runtime packaging. It never labels unexecuted diagnostics passed.
RUN node scripts/build-source-sample-catalog.mjs --root /opt/service-road-performers --out /opt/service-road-performers/catalog
ENV CONTROL_PERFORMANCE_CATALOG_PATH=/opt/service-road-performers/catalog/catalog.json
RUN node scripts/build-stem-runtime.mjs --root /opt/service-road-stems
ENV CONTROL_STEM_RUNTIME_PATH=/opt/service-road-stems/runtime.json \
    CONTROL_STEM_SIX_RUNTIME_PATH=/opt/service-road-stems/runtime-six.json \
    CONTROL_STEM_WORK_ROOT=/app/.runtime/stem-separation
# Brief startup prerequisite check; synthetic/audio suites are manual diagnostics.
RUN sh scripts/runtime-readiness.sh
RUN mkdir -p /app/.runtime && chown -R node:node /app
USER node
# Real TLS verification only: network failures cannot count as rejection.
RUN node /opt/service-road-security/verify-tls.js \
    && /opt/reference-analysis/bin/python -B /opt/service-road-security/verify-tls.py \
    && sh /app/scripts/runtime-smoke.sh
LABEL org.serviceroad.security.emudhra="2026-10-20"
EXPOSE 8787
CMD ["node", "src/api.mjs"]

