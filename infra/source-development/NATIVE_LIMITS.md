# Admission and resource boundaries

These are structural limits, not a runtime/VRAM guarantee or a requested song
duration. The planner chooses a coherent separate output inside the complete
intersection of context, artifact, runtime and funded limits. It must not crop
either source or silently shorten the requested output to fit.

## Source and new-output accounting

- Complete canonical input is 48 kHz float32 WAV; originals and explicit full
  original-to-canonical conversion lineage stay independently hash-bound.
- Native mono24 sample count is floor(canonical frame count / 2). The odd-frame
  count remainder is recorded; this is not lossless original-PCM reconstruction.
- Raw semantic code count is round-half-up(mono24 samples × 25 / 24,000).
- Accepted encoder windows are 720,000 mono samples, except a final subsecond
  tail is merged with its preceding window. Actual native coverage logs and
  actual PCM/code artifact bytes, not arithmetic alone, must prove coverage.
- New-only VAE frames are 1,920 × new-code count − 64. Float32 stereo48k WAV bytes
  are 44 + 8 × frames. Under the retained 64 MiB per-artifact limit, total new
  codes are at most 4,369: nominal 174.76 seconds, decoded 174.7586667 seconds.
  This output limit is not a new source-duration limit.
- Native VAE/code-array limit is 24,576 codes, looser than current publication.
  Whole canonical inputs stay in separate immutable input storage rather than
  being republished as 64-MiB-limited output artifacts.

## Semantic contexts

For every future section and active CFG branch:

text prefix tokens + all primary codes + all previous maximum new budgets +
current maximum new budget must be at most 24,576 tokens.

All sections are preflighted before sampling. Text counts come from the actual
native tokenizer. Source and previous new codes are never abbreviated, reset
or summarized. Each changed section prompt gets a fresh session. CFG guidance
other than exactly float32 1 uses both branches, each with the full source and
prior-new codes. Guidance is finite within 0..20.

The initial full source is repeated in every section prefill. Sum all positive
and negative prefill lengths and all branch sampling budgets; do not budget as
one prefill or use cache sharing across changed text. Non-final section minimum
equals its maximum; the final minimum is explicit and at least one code. A
native end token is not proof of a musically complete ending.

Optional bounded prefill accepts 0..24,576 tokens per append. Zero preserves the
old one-append behavior. A positive bound preserves all IDs, order, absolute
positions and the same request's causal KV state, but numerical/kernel parity
and actual GPU performance remain unqualified.

## Memory and acoustic seams

The recovered AR source defines 28 layers, 8 KV heads, head dimension 128 and
fp16 key/value tensors: payload is 114,688 bytes per allocated cache row per
branch. CUDA grows in 1,024-row buckets and adds 8 rows to avoid selected
256-multiple shapes. During growth, old and new buffers overlap until copying
finishes. CFG holds two caches. These figures exclude weights, activations,
scheduler workspaces, attention scores, noise, latents and allocator overhead.
They are not a peak-memory bound.

For eager prefill of B tokens at context window W, the causal mask has W × B
float32 entries, in addition to attention/workspace tensors. Bounded prefill
reduces graph dimensions but does not reduce the full-source cache. Actual
memory and stage timing must be measured, including any missing or sampled-only
peak evidence. No linear extrapolation from a short accepted input qualifies
the whole-source run.

NAR chunk capacity is floor((24,576 − acoustic text-prefix tokens − 3) / 2).
Native chunking preserves every new code, but acoustic seams remain a listening
question. This candidate sends only sampled new codes to base-model NAR with no
realaudio reconstruction LoRA; the full source prefix is never decoded and
removed by a PCM crop. Existing fixed-source reconstruction retains its own
accepted realaudio-v9 pairing and is a different operation.
