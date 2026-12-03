FROM srdawcpua4211249wus3.azurecr.io/service-road-waveform-yue2@sha256:81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3 AS tooling
USER 0:0
COPY cmake.whl /tmp/source-development-cmake.whl
RUN --network=none /opt/waveform/venv/bin/python -c "import hashlib,zipfile; p='/tmp/source-development-cmake.whl'; assert hashlib.sha256(open(p,'rb').read()).hexdigest()=='3c17bb24dba15f8ecc3fd706afe04264410ef88796f4115c119327c961d5dc57'; z=zipfile.ZipFile(p); assert all(not n.startswith('/') and '..' not in n.split('/') for n in z.namelist()); z.extractall('/opt/source-development-cmake');" \
 && chmod 0755 /opt/source-development-cmake/cmake/data/bin/cmake

FROM docker.io/nvidia/cuda@sha256:6617a625f4090c76c545a0e7d63f2e441718ef9af7f4efe7dd1242a29e289fd7 AS build
USER 0:0
COPY --from=tooling /opt/source-development-cmake/cmake/data/ /opt/cmake/
ENV PATH="/opt/cmake/bin:${PATH}"
WORKDIR /build-source
COPY . /build-source/
RUN --network=none command -v gcc && command -v g++ && command -v make && command -v nvcc \
 && sha256sum --strict --quiet -c BUILD-SHA256SUMS \
 && cmake -S . -B /build -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release \
      -DYUE2_SOURCE_DIR=/build-source/src/yuey.cpp \
      -DSERVICEROAD_EFFECTIVE_SOURCE_PINS=/build-source/effective-source-pins.json \
      -DSERVICEROAD_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=75-real \
 && cmake --build /build --target source-developed-sections srd-new-audio-stages --parallel 2 \
 && mkdir /artifact \
 && cp /build/semantic/source-developed-sections /build/runtime/srd-new-audio-stages /artifact/ \
 && cp /build/CMakeCache.txt /artifact/ \
 && cmake --version > /artifact/cmake-version.txt \
 && nvcc --version > /artifact/nvcc-version.txt \
 && gcc --version > /artifact/gcc-version.txt \
 && g++ --version > /artifact/gxx-version.txt

FROM srdawcpua4211249wus3.azurecr.io/service-road-waveform-yue2@sha256:81a9d571cc0de34366f9d7c2afc247d8b3d6fcbab765c69edbfe89c2d9f1c2a3
USER 0:0
COPY --from=build /artifact/ /opt/source-development/bin/
COPY transport/ /opt/source-development/transport/
COPY python/ /opt/source-development/python/
COPY package_check.py build-context.json package-inputs.json effective-source-pins.json models-manifest.json /opt/source-development/
RUN --network=none /opt/waveform/venv/bin/python /opt/source-development/package_check.py --root /opt/source-development --models /opt/waveform/models --write \
 && chmod -R a-w /opt/source-development
USER 10001:10001
ENV WAVEFORM_MODELS="/opt/waveform/models" \
    WAVEFORM_ACCEPTED_RUNNER="/opt/waveform/runner.py" \
    WAVEFORM_WORK_ROOT="/work" \
    PYTHONUNBUFFERED="1" PYTHONDONTWRITEBYTECODE="1" PIP_NO_INDEX="1"
WORKDIR /work
ENTRYPOINT ["/opt/waveform/venv/bin/python", "/opt/source-development/transport/new_operation_host.py"]
STOPSIGNAL SIGTERM
HEALTHCHECK NONE
