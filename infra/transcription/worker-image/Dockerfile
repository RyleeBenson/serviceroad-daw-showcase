# Deliberately no mutable external Dockerfile frontend and no tag-only FROM.
# Build ONLY from sealed_bundle.py's dedicated context, never the repository root.
FROM docker.io/pytorch/pytorch@sha256:dab81780fd94483b67b4b5679cc0024939b08e48540d39476d284cb29002ed69 AS sealed
USER 0:0
WORKDIR /sealed
COPY . /sealed/
ARG BUNDLE_SHA256
# Anchor the checksum list before executing any code copied from the context.
# build.sh additionally rejects extra files, symlinks and changed permission bits.
# --quiet hides successful checksum lines only; failures stop the && chain.
RUN test "${#BUNDLE_SHA256}" -eq 64 \
 && printf '%s  SHA256SUMS\n' "$BUNDLE_SHA256" | sha256sum --quiet -c - \
 && sha256sum --strict --quiet -c SHA256SUMS \
 && /opt/conda/bin/python -B -I -S sealed_bundle.py install --context /sealed --expected-sha256 "$BUNDLE_SHA256"

FROM docker.io/pytorch/pytorch@sha256:dab81780fd94483b67b4b5679cc0024939b08e48540d39476d284cb29002ed69
USER 0:0
COPY --from=sealed /opt/author /opt/author
COPY --from=sealed /opt/node /opt/node
COPY --from=sealed /opt/service-road /opt/service-road
COPY --from=sealed /opt/author-cache /opt/author-cache
COPY --from=sealed /opt/worker-build /opt/worker-build
ENV PATH="/opt/node/bin:/opt/author/bin:/opt/conda/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    HOME="/work" \
    HF_HOME="/work/hf" \
    HF_HUB_CACHE="/opt/author-cache" \
    HF_HUB_OFFLINE="1" \
    TRANSFORMERS_OFFLINE="1" \
    HF_DATASETS_OFFLINE="1" \
    HF_HUB_DISABLE_IMPLICIT_TOKEN="1" \
    HF_HUB_DISABLE_TELEMETRY="1" \
    HF_HUB_DISABLE_XET="1" \
    TOKENIZERS_PARALLELISM="false" \
    PYTHONNOUSERSITE="1" \
    PYTHONDONTWRITEBYTECODE="1" \
    PYTHONUNBUFFERED="1" \
    OMP_NUM_THREADS="4" \
    PIP_NO_INDEX="1" \
    PIP_DISABLE_PIP_VERSION_CHECK="1" \
    NODE_ENV="production"
# Read-only image layers plus separate per-execution /work and /tmp are expected.
# No listener is exposed and no model initialization is part of an image build.
RUN mkdir -p /work && chown 10001:10001 /work && chmod 0700 /work
USER 10001:10001
WORKDIR /work
ENTRYPOINT ["/opt/author/bin/python", "/opt/service-road/infra/transcription/worker-image/supervisor.py"]
CMD []
STOPSIGNAL SIGTERM
HEALTHCHECK NONE
