#pragma once

// EXPERIMENTAL. Native causal source-prefix generation, not a trained reference
// channel, exact-score performer, inpainting model, or qualified cover route.
#include "yue2/autoregressive.h"

#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace service_road::source_developed {

constexpr std::size_t context_tokens = 24576;

struct SourceBinding {
    std::string asset_id;
    std::string content_sha256;
    std::uint32_t sample_rate = 0;
    std::uint64_t decoded_frames = 0;
};

struct WholePrimaryCodes {
    SourceBinding source;
    // These are host-verified encoder receipts, not proof manufactured here.
    std::string encoder_pcm_sha256;
    std::string encoder_coverage_receipt_sha256;
    std::uint64_t encoder_frames_24khz = 0;
    std::uint64_t covered_begin_frame = 0;
    std::uint64_t covered_end_frame = 0;
    std::vector<std::int32_t> raw_codec_ids;
};

struct ReferenceObservation {
    std::string id;
    std::uint64_t begin_frame = 0;
    std::uint64_t end_frame = 0;
    std::string evidence_excerpt;
    std::string uncertainty;
};

struct WholeReferenceEvidence {
    SourceBinding source;
    std::string evidence_receipt_sha256;
    // These source-relative integer PCM intervals partition the COMPLETE
    // reference in order, without omissions, overlaps, or an invented BPM map.
    std::vector<ReferenceObservation> observations;
};

struct Section {
    std::string id;
    // Every reference observation must reach at least one section. Reprise
    // links are allowed; exact reference interval evidence remains retained.
    std::vector<std::string> observation_ids;
    // Supplied by the evidence compiler. This adapter retains and hashes it;
    // it cannot prove that a textual interpretation is musically appropriate.
    std::string native_style;
    // Codec clock at 25 Hz, NOT bars, beat positions, or phrase guarantees.
    std::uint32_t min_new_frames = 0;
    std::uint32_t max_new_frames = 0;
};

struct SemanticModelProvenance {
    // Host must bind these to the ACTUAL model/tokenizer instances supplied.
    // The pinned public API does not expose loaded-model identity inspection.
    std::string checkpoint_sha256;
    std::string tokenizer_sha256;
    std::string native_source_commit;
    std::vector<std::string> lora_sha256;
};

struct Request {
    std::string overall_style;
    WholePrimaryCodes primary;
    WholeReferenceEvidence reference;
    std::vector<Section> sections;
    SemanticModelProvenance semantic_model;
    yue2::GenerationSampling sampling;
    float guidance_scale = 1.01F;
    // Requires the separately reviewed bounded-causal-prefill patch and build
    // define SERVICEROAD_YUE2_BOUNDED_PREFILL. Zero preserves the pinned API.
    std::uint32_t prefill_chunk_tokens = 0;
    // Section i uses seed + i. Overflow is rejected, not silently wrapped.
    std::uint64_t seed = 0;
};

struct SectionBudget {
    std::string id;
    std::uint64_t seed = 0;
    std::size_t positive_text_prefix_tokens = 0;
    std::size_t negative_text_prefix_tokens = 0;
    std::size_t full_source_tokens = 0;
    std::size_t prior_new_tokens_upper_bound = 0;
    std::size_t positive_prefill_tokens_upper_bound = 0;
    std::size_t negative_prefill_tokens_upper_bound = 0;
    std::size_t positive_context_tokens_upper_bound = 0;
    std::size_t negative_context_tokens_upper_bound = 0;
    std::uint32_t max_new_frames = 0;
};

struct Preflight {
    std::vector<SectionBudget> sections;
    std::size_t total_new_frames_upper_bound = 0;
    std::uint64_t total_prefill_tokens_upper_bound = 0;
    std::uint64_t total_source_tokens_refed = 0;
    std::uint64_t total_sample_steps_upper_bound = 0;
    std::uint64_t total_branch_sample_steps_upper_bound = 0;
    bool classifier_free_guidance = false;
    // Bounds are token accounting only, NOT a runtime/VRAM/cost prediction.
};

struct SectionReceipt {
    struct PrefillProgress {
        std::uint32_t consumed = 0;
        std::uint32_t total = 0;
    };
    std::string id;
    std::string control_text;
    std::string control_text_sha256;
    std::string native_style_sha256;
    std::vector<ReferenceObservation> reference_observations;
    std::string evidence_receipt_sha256;
    std::string primary_content_sha256;
    std::string primary_encoder_coverage_receipt_sha256;
    std::string primary_raw_codes_sha256;
    std::string reference_content_sha256;
    std::string prior_new_raw_codes_sha256;
    std::string positive_prefix_ids_sha256;
    std::string negative_prefix_ids_sha256;
    std::string sampled_vocabulary_ids_sha256;
    std::string new_raw_codes_sha256;
    std::string cumulative_new_raw_codes_sha256;
    SemanticModelProvenance semantic_model;
    std::uint64_t seed = 0;
    std::size_t positive_text_prefix_tokens = 0;
    std::size_t negative_text_prefix_tokens = 0;
    std::size_t full_source_tokens = 0;
    std::size_t prior_new_tokens = 0;
    std::size_t positive_prefill_tokens = 0;
    std::size_t negative_prefill_tokens = 0;
    std::size_t generated_codec_frames = 0;
    std::size_t cumulative_generated_codec_frames = 0;
    std::uint32_t effective_min_tokens = 0;
    std::uint32_t effective_max_tokens = 0;
    float guidance_scale = 1.0F;
    std::uint32_t prefill_chunk_tokens = 0;
    // Exact callback sequence, without inventing branch labels or GPU timing.
    std::vector<PrefillProgress> prefill_progress_trace;
    bool classifier_free_guidance = false;
    bool reached_music_end = false;
    // A budget boundary is NOT claimed as a completed musical phrase/section.
    bool codec_budget_boundary = false;
};

struct SectionResult {
    SectionReceipt receipt;
    // Exact IDs retained for diagnostic provenance. Never treat full prefixes
    // as output to render. Only new_raw_codec_ids belong in the new piece.
    std::vector<std::int32_t> positive_prefix_ids;
    std::vector<std::int32_t> negative_prefix_ids;
    std::vector<std::int32_t> sampled_vocabulary_ids;
    std::vector<std::int32_t> new_raw_codec_ids;
};

struct Result {
    Preflight preflight;
    // ONLY newly sampled raw [0,32767] IDs. No source prefix, no PCM cropping.
    std::vector<std::int32_t> new_raw_codec_ids;
    std::vector<SectionResult> sections;
};

struct Control {
    std::function<bool()> should_cancel;
    std::function<void(std::size_t section, std::uint32_t current,
                       std::uint32_t total)> on_progress;
    std::function<void(std::size_t section, std::size_t current,
                       std::size_t total)> on_prefill_progress;
    // Called immediately after a complete section result is validated. The
    // host may persist/audition incrementally. Later failure does not undo it.
    std::function<void(const SectionResult &,
                       const std::vector<std::int32_t> & cumulative_new_codes)> on_section;
};

// Host should call before loading paid/large models. generate_sections repeats
// the same all-future-sections preflight before its first native model call.
Preflight preflight(const Request &, const yue2::TextTokenizer &);
Result generate_sections(const Request &, const yue2::TextTokenizer &,
                         yue2::AutoregressiveModel &, const Control & = {});

// Standard SHA-256. IDs are canonical unsigned 32-bit little-endian bytes,
// without a count/header, independent of the machine's native endianness.
std::string sha256_bytes(const std::string &);
std::string sha256_ids(const std::vector<std::int32_t> &);
std::string sha256_file(const std::string & path);

} // namespace service_road::source_developed
