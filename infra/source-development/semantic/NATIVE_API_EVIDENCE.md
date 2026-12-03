# Pinned API evidence, not capability extrapolation

Pinned source commit: `5e37b55d69b05ea6bb6518f31f22e2f2b61d6b8f`. Paths below refer to the already retained `audio-route-runtime-20261025` snapshot. Source hashes are checked by `tests/run_offline_tests.py` and recorded in its receipt.

- `yuey-generation-pinned.h`: `kMusicStartToken=151851`, `kMusicEndToken=151852`, `kCodecOffset=151853`, `kCodecSize=32768`; `SongRequest.semantic_prefix` is raw codec IDs, not vocabulary IDs. The new adapter does not redefine these constants.
- `yuey-generation.cpp:892-960`: native off-mode instruction and positive/negative prefix construction. Positive is EOD + ordinary request text + ABC_START + ABC_END + MUSIC_START. Negative is EOD + ordinary instruction text + MUSIC_START. No invented source separator exists. These exact five function bodies, not a rewritten protocol imitation, are compiled in the offline harness with a synthetic tokenizer.
- `yuey-generation-pipeline-pinned.cpp:444-569`: stock native source-prefix path appends `kCodecOffset + code` to positive and negative CFG prefixes, invokes the semantic phase, then validates vocabulary IDs and subtracts the offset. The stock pipeline subsequently prepends source raw IDs to its render stream; **this adapter intentionally does not copy that source-output behavior**. It uses only `generate`/`generate_cfg`'s newly returned IDs as its output and states the causal-prefix limitation.
- `yuey-autoregressive.h:43-65,101-115` (unpatched): the public native controls and `generate`/`generate_cfg` signatures are directly consumed, not guessed. Optional prefill controls exist only in the separately reviewed patch; the base-header build rejects nonzero chunk requests.
- `yuey-autoregressive.cpp:1130-1164`: the semantic sampler admits only codec vocabulary IDs and, once `step >= min_tokens`, MUSIC_END. Therefore `min_tokens=max_tokens` suppresses MUSIC_END throughout a non-final section's sampling loop. No fake structural end token or `force_stop` is used.
- `yuey-autoregressive.cpp:1227-1235,1282-1390`: both branches are individually context-checked against 24,576. Each call creates a fresh session, pre-fills its prefix, and stores only newly sampled non-stop tokens in `AutoregressiveResult.tokens`. MUSIC_END sets `reached_end` and is not added. These facts justify raw-code conversion and the returned-budget/end invariants; they do not prove musical effectiveness.
- `yuey-mert2-encoder.cpp:905-986` plus retained `semantic-tail-coverage.patch`: semantic code count uses native nearest-integer rounding of 24-kHz mono input to 25 Hz. The unpatched chunk loop could drop a subsecond remainder. A full expected code count by itself therefore cannot establish complete waveform consumption; host validation must inspect the patched native coverage log and actual artifacts.
- `yuey-autoregressive.cpp:1395-1460`: flow synthesis accepts raw semantic IDs and adds codec offsets internally. Its acoustic context uses `(context_length - generation_prefix_tokens - 3)/2` frames per chunk. The semantic adapter does not call it and does not claim its chunks are semantic/music sections.
- Actual recovered `upstream/include/yue2/tokenizer.h` declares a string-path constructor and ordinary-token BPE that deliberately does not parse special-looking strings as control tokens. The production adapter/CLI compile against this exact header; the runtime test tokenizer remains explicitly synthetic.

The public opaque model API does not expose loaded-weight/adapter identity inspection or a trained multi-source reference interface. Neither is asserted. The CLI hashes actual model/tokenizer files and constructs a no-LoRA base AR model; direct library callers must supply honest model bindings. NN inference, GPU operation, model sensitivity to these changing prompts, genre/source adherence, arrangement quality, and acoustic/listening acceptance are all untested by this offline work.

## Exact archive reconciliation and real linkage

The complete accepted source archive was recovered after the initial API audit.
Production CMake now pins its exact headers rather than connector snapshots with
one added trailing newline: generation.h SHA-256
460f7bc3bd357ed6a35f90ded92d6e46669c15d89c5405b11d9b5bb5fe74445f;
tokenizer.h 9069968a1e00bfacf7c81b52cadb98d17849e73cbc0852639d7c548a26e3c360;
accepted AR header 419e1c22d87edbcdc8f5d600cbfc18f5d7b641ec239d36f73d9c7edae4ab8efe;
bounded-prefill AR header 1460d3cc316dd68ec8aeb2922241c6d9aac9ba33d8d1cf7a494aaa015ab76f9d.

The bounded-prefill overlay preserves the accepted runtime-input-lifetime and
semantic-tail fixes. Both actual targets fully link with static GGML on CPU.
That closes the missing implementation/symbol boundary but does not qualify
CUDA execution or any musical property. Historical stub tests remain labeled
synthetic and are not shipped as replacement native engines.
