# Service Road GPU Generation Renderer (audio-cpp YuE2)

## Overview

The generation engine is a custom C++ runtime based on `audio.cpp` with ggml CUDA acceleration, specialized for YuE2-3B music generation with truthfulness receipts.

## Active Production Deployment

- **Azure Container Apps Environment**: `<container-env>` (West US 3)
- **Container App**: `ca-serviceroad-yue2-gpu`
- **Active Revision**: `ca-serviceroad-yue2-gpu--receipt0924`
- **Pinned Image Digest**: `<registry>.azurecr.io/audio-cpp-yue2@sha256:898699c2d96c23a4120915174b81bdc25b4abcda4077151aa6a08f001406fa65`
- **Workload Profile**: `consumption-gpu-t4` (Tesla T4, 8 vCPU, 56 GiB RAM)
- **Model**: `yue2-q4` (`/models/Yue2-3B-Q4_0/yue2-3b-q4_0.gguf`)
- **Backend**: `cuda` (sm_75 Turing)
- **Listening Port**: `8080` (HTTP)

## Generation Contract

- `POST /v1/tasks/run` accepts generation parameters:
  - `lyrics`: Formatted lyrics text with section markers.
  - `style`: Genre, instrumentation, and mood descriptors.
  - `seed`: Unsigned 64-bit integer seed for reproducible generation.
  - `cot`: Chain-of-thought mode (`"off"`, `"melody"`, `"full"`).
  - `guidance_scale`: Guidance strength (default 1.0).
  - `num_inference_steps`: ODE inference steps (default 8).
  - `semantic_min_tokens` & `semantic_max_tokens`: Generation token boundaries.
  - `abc`: Optional symbolic ABC notation.
- Returns:
  - Audio output (PCM16 WAV).
  - Generation receipt artifact: effective parsed settings, timing, device backend, and model identifier.

## Build Layer

1. Base engine image built from `audio.cpp` patched with `receipt-candidate-source.patch`.
2. Server configuration copied from `server.json`.
3. Pushed to `<registry>.azurecr.io/audio-cpp-yue2`.
