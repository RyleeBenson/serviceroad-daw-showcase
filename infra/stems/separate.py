"""Split one WAV into six stems with BS-RoFormer SW on the GPU.

Input:  a stereo WAV (any rate; audio-separator resamples to 44.1 kHz).
Output: drums/bass/other/vocals/guitar/piano WAVs (float32, 44.1 kHz, stereo)
        in --out, plus receipt.json describing exactly what ran.

The model file is baked into the image under AUDIO_SEPARATOR_MODEL_DIR; the
job never downloads anything at runtime.
"""
import argparse
import hashlib
import json
import os
import sys
import time

MODEL = "BS-Roformer-SW.ckpt"
STEMS = ("drums", "bass", "other", "vocals", "guitar", "piano")


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--overlap", type=int, default=2)
    args = parser.parse_args()

    import soundfile
    import torch
    from audio_separator.separator import Separator

    if not torch.cuda.is_available():
        sys.exit("stems_gpu_unavailable: CUDA is not available in this execution.")
    os.makedirs(args.out, exist_ok=True)
    started = time.time()
    separator = Separator(
        model_file_dir=os.environ["AUDIO_SEPARATOR_MODEL_DIR"],
        output_dir=args.out,
        output_format="WAV",
        sample_rate=44100,
        use_autocast=True,  # fp16 on Turing (no bf16); MVSEP shows <0.1 dB loss for SW
        mdxc_params={"segment_size": 256, "batch_size": 1, "overlap": args.overlap, "override_model_segment_size": False, "pitch_shift": 0},
    )
    separator.load_model(model_filename=MODEL)
    loaded = time.time()
    names = {stem: f"stem_{stem}" for stem in STEMS}
    written = separator.separate(args.input, {stem.capitalize(): name for stem, name in names.items()})
    finished = time.time()

    outputs = []
    for stem in STEMS:
        path = next((os.path.join(args.out, os.path.basename(item)) for item in written if os.path.basename(item).startswith(names[stem] + ".")), None)
        if not path or not os.path.exists(path):
            sys.exit(f"stems_output_missing: {stem} was not written (got {written}).")
        audio, rate = soundfile.read(path, dtype="float32", always_2d=True)
        outputs.append({"name": stem, "file": os.path.basename(path), "sha256": sha256(path),
                        "sampleRateHz": rate, "channels": audio.shape[1], "sampleCount": audio.shape[0]})

    receipt = {
        "version": 1, "model": MODEL, "modelSha256": sha256(os.path.join(os.environ["AUDIO_SEPARATOR_MODEL_DIR"], MODEL)),
        "overlap": args.overlap, "precision": str(getattr(separator, "effective_precision", "autocast")),
        "gpu": torch.cuda.get_device_name(0), "inputSha256": sha256(args.input),
        "loadSeconds": round(loaded - started, 2), "separateSeconds": round(finished - loaded, 2), "outputs": outputs,
    }
    with open(os.path.join(args.out, "receipt.json"), "w") as handle:
        json.dump(receipt, handle, indent=2)
    print(json.dumps({"event": "stems_completed", "separateSeconds": receipt["separateSeconds"], "gpu": receipt["gpu"]}))


if __name__ == "__main__":
    main()
