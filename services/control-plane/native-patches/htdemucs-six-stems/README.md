# Narrow HTDemucs six-stem native backport

This directory extends the existing native separator, without replacing the engine or changing the four-stem checkpoint.

- Base: `0xShug0/audio.cpp@f2b4937306daa25f5c78520f3c626ed31495a37a`.
- Upstream: [PR694](https://github.com/0xShug0/audio.cpp/pull/694), commit [94bd4656399180befc141b17bd6696bf84df0a9f](https://github.com/0xShug0/audio.cpp/commit/94bd4656399180befc141b17bd6696bf84df0a9f).
- Exact selected-file patch SHA256: `8913dd3d94c188f46e6e98d2eb74bb4a940882988079ce278958aec0e4a25faf`.
- Seven upstream files only; no adapted hunks and no other upstream commits. Full upstream documentation/WebUI/generated assets were intentionally omitted. `PROVENANCE.json` records the selection and original parent.

The patch adds the six-stem loader/spec; retains the four-stem loader; handles the six-stem checkpoint's absent channel samplers (`bottom_channels=0` → 384 transformer channels); uses the existing explicit scaled-dot-product attention fallback for unsupported flash-attention head width48; and uses the upstream graph-resource release fix. The shared CMake `demucs` module is selected by the existing `htdemucs` alias and registers both families. The canonical six-stem CLI family is `htdemucs_6stems`; `htdemucs_6s` is its alias.

## Packaging and runtime identity

The CPU Dockerfile checks the exact base commit and vendored patch hash, applies the patch, builds the same CPU-only CLI, and retains both pinned F16 artifacts. It writes:

- `source/commit.txt`: unchanged base commit;
- `source/htdemucs-six.patch.sha256`: exact applied patch digest;
- `source/htdemucs-six.patch` and `source/htdemucs-six-provenance.json`;
- original audio.cpp and official Demucs license notices.

Do not identify this patched binary as the unmodified base solely because its Git HEAD is unchanged. Runtime admission binds the base, backport, actual tool bytes and selected model bytes. Four-stem legacy compatibility and six-stem opt-in/readiness are handled by the separate application runtime patch.

## Local validation completed, 2026-10-29

The exact base plus this patch compiled successfully using GCC14.2/CMake3.31.6, Release CPU-only, two build jobs. Local compile wall time181.44s; observed process-group RSS peaked683,986,944bytes; no guard fired. This is not a production GCC13/bookworm Docker build or ABI qualification.

Both original four-stem and six-stem GGUF downloads matched their exact pinned hashes/byte counts. CLI loader enumeration and metadata inspection passed for four-stem, six-stem canonical family and its alias. `validate-assets.cpp` linked to the built native runtime and called **only** the asset/config parser: it verified exact ordered four/six source names, stereo44.1kHz, preserved four-stem channel sampler512/head64, and six-stem absent sampler384/head48.

No native audio inference, graph forward pass, source separation parity run, paid job, image build, deployment or musical-acceptance claim was made by this validation. The diagnostic source deliberately does not construct `HTDemucsPipeline`. The earlier accepted guitar came from the separately recorded official Python checkpoint, not this binary. The subsequent local YuE2 output was owner-rejected; that is not a six-stem native result.

Static packaging tests: `node --test test/stem-native-backport.test.mjs`. Artifact/config validation evidence and hashes are summarized in `VALIDATION.json`; detailed local logs are under `ServiceRoad/native-sixstem-validation-20261029`.

## Reproducing the upstream patch

Fetch the base and upstream commit with its parent, then produce:

```sh
git diff 94bd4656399180befc141b17bd6696bf84df0a9f^ 94bd4656399180befc141b17bd6696bf84df0a9f -- \
  CMakeLists.txt include/engine/models/demucs/assets.h include/engine/models/demucs/session.h \
  model_specs/htdemucs_6stems.json src/models/demucs/assets.cpp \
  src/models/demucs/pipeline.cpp src/models/demucs/session.cpp
```

The result must match the pinned patch hash. Apply it only after checking the exact base. Preserve `LICENSE-Demucs` and the native source license. These component notices do not establish rights in uploaded recordings or constitute product-wide legal clearance.


## Installed-runtime packaging check

The application packager was also executed against this compiled binary and both real verified weights, with the exact base/patch source records. It produced `runtime.json` and `runtime-six.json`. Application capability checks returned `provisional_audition` for the original four-stem variant and enabled six-stem variant, with exact target sets and hashes; the six-stem variant correctly returned `disabled` when its explicit feature flag was false. No model inference was performed. This does not replace production-image qualification.
