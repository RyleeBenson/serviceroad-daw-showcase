# Thin task-bounded renderer wrapper. No model inference or C++ rebuild in build.
# Engine import must preserve this exact manifest digest before the build.
FROM srdawcpua4211249wus3.azurecr.io/service-road-control-api@sha256:855dfc73162ecd8ac352b0544967621b590911f83ac306a7e7e3e2471a32f421 AS verified-node
FROM srdawcpua4211249wus3.azurecr.io/service-road-renderer-engine@sha256:898699c2d96c23a4120915174b81bdc25b4abcda4077151aa6a08f001406fa65
USER root
ARG SECURITY_BUILD_NONCE
ARG RUNTIME_SOURCE_COMMIT
RUN test -n "$SECURITY_BUILD_NONCE" \
 && echo "$RUNTIME_SOURCE_COMMIT" | grep -Eq '^[a-f0-9]{40}$' \
 && . /etc/os-release && test "$ID" = ubuntu && test "$VERSION_ID" = 24.04 \
 && echo 'cc1fca205dfbc067c0e62352a13c413f58587ed7f57cfb44dbc17cf1e33687d7  /app/audiocpp_server' | sha256sum -c - \
 && apt-get update \
 && apt-get install -y --no-install-recommends --only-upgrade ca-certificates \
 && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' ca-certificates)" ge '20260816ubuntu0.24.04.1' \
 && rm -rf /var/lib/apt/lists/*
COPY --from=verified-node /usr/local/bin/node /opt/node/bin/node
COPY --from=verified-node /app/package.json /app/pnpm-lock.yaml /opt/service-road/services/control-plane/
COPY --from=verified-node /app/node_modules/ /opt/service-road/services/control-plane/node_modules/
ENV NODE_OPTIONS="${NODE_OPTIONS} --use-openssl-ca" \
    SSL_CERT_FILE="/etc/ssl/certs/ca-certificates.crt"
COPY infra/renderer/job-image/ /opt/service-road/infra/renderer/job-image/
COPY services/control-plane/src/renderer-job-protocol.mjs /opt/service-road/services/control-plane/src/renderer-job-protocol.mjs
RUN /opt/node/bin/node --version \
 && /opt/node/bin/node -e 'const r=require("node:module").createRequire("/opt/service-road/services/control-plane/package.json"); r("@azure/identity"); r("@azure/storage-blob"); console.log("SEALED_AZURE_SDK_IMPORTS_PASSED")' \
 && /usr/bin/python3 -c 'import ssl,sys; assert sys.version_info >= (3,12); print(ssl.OPENSSL_VERSION)' \
 && /opt/node/bin/node --check /opt/service-road/infra/renderer/job-image/runtime.mjs \
 && /opt/node/bin/node --check /opt/service-road/infra/renderer/job-image/blob-store.mjs \
 && /usr/bin/python3 -c 'import ast,pathlib; [ast.parse(p.read_text()) for p in pathlib.Path("/opt/service-road/infra/renderer/job-image").glob("*.py")]' \
 && chmod -R a+rX /opt/service-road /opt/node
WORKDIR /app
USER ubuntu
RUN timeout --signal=TERM --kill-after=5s 180s /opt/node/bin/node /opt/service-road/infra/renderer/job-image/security/verify-tls.cjs > /tmp/renderer-node-tls.jsonl \
 && timeout --signal=TERM --kill-after=5s 180s /usr/bin/python3 -I -B /opt/service-road/infra/renderer/job-image/security/verify-tls.py > /tmp/renderer-python-tls.jsonl
USER root
RUN /usr/bin/python3 -I -B /opt/service-road/infra/renderer/job-image/security/write-build-receipt.py \
 && chmod a+r /opt/service-road/infra/renderer/job-image/build-security-receipt.json
USER ubuntu
LABEL org.serviceroad.renderer.engine="sha256:898699c2d96c23a4120915174b81bdc25b4abcda4077151aa6a08f001406fa65" \
      org.serviceroad.renderer.source="$RUNTIME_SOURCE_COMMIT" \
      org.serviceroad.security.emudhra="2026-10-21"
ENTRYPOINT ["/usr/bin/python3", "-I", "-B", "/opt/service-road/infra/renderer/job-image/supervisor.py"]
CMD []
