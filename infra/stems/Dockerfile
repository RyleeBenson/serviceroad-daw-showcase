# sr-stems-t4: six-stem separation with BS-RoFormer SW on a T4.
# Build in ACR (see README.md). The model is baked in; nothing downloads at runtime.
FROM docker.io/pytorch/pytorch:2.5.1-cuda12.4-cudnn9-runtime
USER 0:0
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libsndfile1 build-essential && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /opt/stems/requirements.txt
RUN pip install --no-cache-dir -r /opt/stems/requirements.txt
ENV AUDIO_SEPARATOR_MODEL_DIR=/opt/stems/models
RUN mkdir -p /opt/stems/models \
 && audio-separator --download_model_only -m BS-Roformer-SW.ckpt --model_file_dir /opt/stems/models \
 && test "$(stat -c %s /opt/stems/models/BS-Roformer-SW.ckpt)" = "699412152"
COPY separate.py entrypoint.py /opt/stems/
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HF_HUB_OFFLINE=1 HOME=/work
RUN mkdir -p /work && chown 10001:10001 /work && chmod 0700 /work
USER 10001:10001
WORKDIR /work
ENTRYPOINT ["python", "/opt/stems/entrypoint.py"]
