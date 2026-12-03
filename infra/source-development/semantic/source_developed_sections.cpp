#include "source_developed_sections.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <fstream>
#include <iomanip>
#include <limits>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>

namespace service_road::source_developed {
namespace {

[[noreturn]] void invalid(const std::string & reason) {
    throw std::invalid_argument("source-developed semantic experiment: " + reason);
}

bool hex_string(const std::string & value, std::size_t length) {
    return value.size() == length && std::all_of(value.begin(), value.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

void require_hash(const std::string & value, const char * name) {
    if (!hex_string(value, 64)) invalid(std::string(name) + " must be lowercase SHA-256");
}

void require_text(const std::string & value, const char * name, std::size_t max_size = 4096) {
    if (value.empty() || value.size() > max_size ||
        value.find_first_not_of(" \t\r\n") == std::string::npos || value.find('\0') != std::string::npos) {
        invalid(std::string(name) + " must be nonempty bounded text without NUL");
    }
}

void validate_binding(const SourceBinding & binding) {
    require_text(binding.asset_id, "source asset identity", 1024);
    require_hash(binding.content_sha256, "source content hash");
    if (binding.sample_rate == 0 || binding.decoded_frames == 0) invalid("empty source extent");
}

// Small, dependency-free SHA-256, with standard known-answer and independent
// hashlib checks in the offline suite. No host-endian reinterpret_cast hashing.
std::uint32_t ror(std::uint32_t value, unsigned n) { return (value >> n) | (value << (32 - n)); }

class Sha256 {
public:
    void update(const std::uint8_t * bytes, std::size_t count) {
        total_ += count;
        while (count) {
            const auto take = std::min<std::size_t>(64-used_, count);
            std::copy_n(bytes,take,block_.begin()+static_cast<std::ptrdiff_t>(used_));
            bytes+=take; count-=take; used_+=take;
            if (used_==64) { compress(block_.data()); used_=0; }
        }
    }
    std::string finish() {
        const auto bits=total_*8;
        const std::uint8_t one=0x80, zero=0;
        update(&one,1);
        while (used_!=56) update(&zero,1);
        std::array<std::uint8_t,8> suffix{};
        for (unsigned i=0;i<8;++i) suffix[i]=static_cast<std::uint8_t>(bits>>(56-8*i));
        update(suffix.data(),suffix.size());
        std::ostringstream out;
        out << std::hex << std::setfill('0');
        for (auto x:h) out << std::setw(8) << x;
        return out.str();
    }
private:
    std::array<std::uint8_t,64> block_{};
    std::size_t used_=0;
    std::uint64_t total_=0;
    std::array<std::uint32_t,8> h={
        0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19};
    void compress(const std::uint8_t * data) {
    static constexpr std::array<std::uint32_t, 64> k = {
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2};
        std::array<std::uint32_t, 64> w{};
        for (std::size_t i = 0; i < 16; ++i) {
            for (std::size_t j = 0; j < 4; ++j) w[i] = (w[i] << 8) | data[4 * i + j];
        }
        for (std::size_t i = 16; i < 64; ++i) {
            const auto s0 = ror(w[i-15],7) ^ ror(w[i-15],18) ^ (w[i-15] >> 3);
            const auto s1 = ror(w[i-2],17) ^ ror(w[i-2],19) ^ (w[i-2] >> 10);
            w[i] = w[i-16] + s0 + w[i-7] + s1;
        }
        auto a=h[0], b=h[1], c=h[2], d=h[3], e=h[4], f=h[5], g=h[6], z=h[7];
        for (std::size_t i = 0; i < 64; ++i) {
            const auto s1 = ror(e,6) ^ ror(e,11) ^ ror(e,25);
            const auto ch = (e & f) ^ (~e & g);
            const auto t1 = z + s1 + ch + k[i] + w[i];
            const auto s0 = ror(a,2) ^ ror(a,13) ^ ror(a,22);
            const auto maj = (a & b) ^ (a & c) ^ (b & c);
            const auto t2 = s0 + maj;
            z=g; g=f; f=e; e=d+t1; d=c; c=b; b=a; a=t1+t2;
        }
        h[0]+=a; h[1]+=b; h[2]+=c; h[3]+=d; h[4]+=e; h[5]+=f; h[6]+=g; h[7]+=z;
    }
};

std::string digest(const std::vector<std::uint8_t> & bytes) {
    Sha256 state;
    state.update(bytes.data(),bytes.size());
    return state.finish();
}

void validate_sampling(const yue2::GenerationSampling & s) {
    if (!std::isfinite(s.temperature) || s.temperature < 0 || s.temperature > 5 ||
        !std::isfinite(s.top_p) || s.top_p <= 0 || s.top_p > 1 || s.top_k < 1 ||
        !std::isfinite(s.repetition_penalty) || s.repetition_penalty <= 0 ||
        s.penalty_window < 1 || s.penalty_window > 100) invalid("invalid native sampling parameters");
}

void validate_request(const Request & request) {
    require_text(request.overall_style, "overall style");
    validate_sampling(request.sampling);
    validate_binding(request.primary.source);
    validate_binding(request.reference.source);
    require_hash(request.primary.encoder_pcm_sha256, "encoder PCM hash");
    require_hash(request.primary.encoder_coverage_receipt_sha256, "encoder coverage receipt hash");
    require_hash(request.reference.evidence_receipt_sha256, "reference evidence receipt hash");
    require_hash(request.semantic_model.checkpoint_sha256, "semantic model hash");
    require_hash(request.semantic_model.tokenizer_sha256, "text tokenizer hash");
    if (!hex_string(request.semantic_model.native_source_commit, 40)) invalid("native source commit is not a Git SHA-1");
    if (!request.semantic_model.lora_sha256.empty()) {
        invalid("this experiment requires a base AR model, not a realaudio NAR LoRA model");
    }
    const auto & primary = request.primary;
    if (primary.encoder_frames_24khz < 24000 || primary.covered_begin_frame != 0 ||
        primary.covered_end_frame != primary.encoder_frames_24khz) {
        invalid("complete primary encoder input coverage is required; never truncate the source");
    }
    const auto ideal_24k = static_cast<long double>(primary.source.decoded_frames) * 24000 /
        primary.source.sample_rate;
    if (std::abs(ideal_24k - static_cast<long double>(primary.encoder_frames_24khz)) > 1.0L) {
        invalid("primary encoder extent differs by more than rate-conversion rounding");
    }
    const auto expected_codes = primary.encoder_frames_24khz / 960 +
        (primary.encoder_frames_24khz % 960 >= 480 ? 1 : 0);
    if (primary.raw_codec_ids.empty() || primary.raw_codec_ids.size() != expected_codes) {
        invalid("primary code count does not match the complete 25-Hz encoder extent");
    }
    for (auto code : primary.raw_codec_ids) {
        if (code < 0 || code >= yue2::kCodecSize) invalid("primary input is not raw codec IDs [0,32767]");
    }
    if (request.sections.empty() || request.sections.size() > context_tokens) invalid("no sections or too many sections");
    if (request.seed > std::numeric_limits<std::uint64_t>::max() - (request.sections.size() - 1)) invalid("section seed overflow");
    if (!std::isfinite(request.guidance_scale) || request.guidance_scale < 0 || request.guidance_scale > 20) invalid("invalid guidance scale");
    if (request.prefill_chunk_tokens > context_tokens) invalid("prefill chunk exceeds native context");
#ifndef SERVICEROAD_YUE2_BOUNDED_PREFILL
    if (request.prefill_chunk_tokens != 0) invalid("nonzero prefill chunk requires the reviewed native prefill patch");
#endif
    std::map<std::string, const ReferenceObservation *> observations;
    std::uint64_t cursor = 0;
    for (const auto & o : request.reference.observations) {
        require_text(o.id, "observation ID", 256);
        require_text(o.evidence_excerpt, "reference evidence excerpt", 16384);
        require_text(o.uncertainty, "reference evidence uncertainty", 4096);
        if (!observations.emplace(o.id, &o).second || o.begin_frame != cursor ||
            o.end_frame <= o.begin_frame || o.end_frame > request.reference.source.decoded_frames) {
            invalid("reference observations must uniquely and continuously cover the whole source");
        }
        cursor = o.end_frame;
    }
    if (cursor != request.reference.source.decoded_frames) invalid("reference evidence omits the source tail");
    std::set<std::string> covered, section_ids;
    for (const auto & s : request.sections) {
        require_text(s.id, "section ID", 256);
        require_text(s.native_style, "section native style");
        if (!section_ids.insert(s.id).second) invalid("section IDs must be unique");
        if (s.min_new_frames < 1 || s.max_new_frames < s.min_new_frames ||
            s.max_new_frames > context_tokens) invalid("invalid section codec-clock budget");
        if (s.observation_ids.empty()) invalid("section has no reference evidence");
        std::set<std::string> local_ids;
        for (const auto & id : s.observation_ids) {
            if (!observations.count(id) || !local_ids.insert(id).second) invalid("absent or duplicate section observation link");
            covered.insert(id);
        }
    }
    if (covered.size() != observations.size()) invalid("whole-reference evidence does not all reach native controls");
}

std::string control_text(const Request & request, std::size_t index) {
    // Plain text only. There are no invented model tokens or source separators.
    return request.overall_style + "\nInstrumental music only; no sung or spoken vocals.\n" +
        "Develop new musical material from the complete preceding source context.\n" +
        "New section " + std::to_string(index + 1) + " of " + std::to_string(request.sections.size()) + ".\n" +
        request.sections[index].native_style + "\n" +
        "Use these relative changes as musical guidance, not as an exact beat grid.\n";
}

void validate_native_prefix(const std::vector<std::int32_t> & prefix, bool positive) {
    const std::size_t suffix = positive ? 3 : 1;
    if (prefix.size() < suffix + 1 || prefix.front() != yue2::kEodToken ||
        prefix.back() != yue2::kMusicStartToken) invalid("unexpected native off-mode prefix protocol");
    if (positive && (prefix[prefix.size()-3] != yue2::kAbcStartToken ||
                     prefix[prefix.size()-2] != yue2::kAbcEndToken)) invalid("native ABC delimiters were not preserved");
    for (std::size_t i=1; i<prefix.size()-suffix; ++i) {
        if (prefix[i] < 0 || prefix[i] >= yue2::kEodToken) invalid("control text encoded a special/non-text token");
    }
}

struct PreparedSection {
    yue2::SongRequest song;
    std::vector<std::int32_t> positive;
    std::vector<std::int32_t> negative;
};

struct Prepared {
    Preflight budget;
    std::vector<PreparedSection> sections;
};

Prepared prepare(const Request & request, const yue2::TextTokenizer & tokenizer) {
    validate_request(request);
    Prepared result;
    result.budget.classifier_free_guidance = request.guidance_scale != 1.0F;
    const std::size_t branches = result.budget.classifier_free_guidance ? 2 : 1;
    std::size_t prior_max = 0;
    for (std::size_t i=0; i<request.sections.size(); ++i) {
        PreparedSection s;
        s.song.style = control_text(request, i);
        s.song.symbolic_mode = yue2::SymbolicMode::off;
        s.song.lyrics.clear();
        // The native instrumental flag requires symbolic planning. We do not
        // enable it or claim its effect. Instrumental control is text-only here.
        s.song.instrumental = false;
        s.song.guidance_scale = request.guidance_scale;
        s.song.seed = request.seed + i;
        s.positive = yue2::make_positive_prefix(s.song, tokenizer);
        validate_native_prefix(s.positive, true);
        if (result.budget.classifier_free_guidance) {
            s.negative = yue2::make_negative_prefix(s.song, tokenizer);
            validate_native_prefix(s.negative, false);
        }
        SectionBudget b;
        b.id = request.sections[i].id;
        b.seed = s.song.seed;
        b.positive_text_prefix_tokens = s.positive.size();
        b.negative_text_prefix_tokens = s.negative.size();
        b.full_source_tokens = request.primary.raw_codec_ids.size();
        b.prior_new_tokens_upper_bound = prior_max;
        b.max_new_frames = request.sections[i].max_new_frames;
        // All operands are bounded before sums. Never reduce a future budget.
        if (s.positive.size() > context_tokens || s.negative.size() > context_tokens ||
            b.full_source_tokens > context_tokens || prior_max > context_tokens) invalid("native prefix exceeds context");
        b.positive_prefill_tokens_upper_bound = s.positive.size() + b.full_source_tokens + prior_max;
        b.negative_prefill_tokens_upper_bound = s.negative.empty() ? 0 : s.negative.size() + b.full_source_tokens + prior_max;
        b.positive_context_tokens_upper_bound = b.positive_prefill_tokens_upper_bound + b.max_new_frames;
        b.negative_context_tokens_upper_bound = s.negative.empty() ? 0 : b.negative_prefill_tokens_upper_bound + b.max_new_frames;
        if (b.positive_context_tokens_upper_bound > context_tokens ||
            b.negative_context_tokens_upper_bound > context_tokens) {
            invalid("future section " + b.id + " exceeds 24576 tokens; source truncation is forbidden");
        }
        prior_max += b.max_new_frames;
        result.budget.total_prefill_tokens_upper_bound += b.positive_prefill_tokens_upper_bound + b.negative_prefill_tokens_upper_bound;
        result.budget.total_source_tokens_refed += branches * b.full_source_tokens;
        result.budget.total_sample_steps_upper_bound += b.max_new_frames;
        result.budget.total_branch_sample_steps_upper_bound += branches * b.max_new_frames;
        result.budget.sections.push_back(b);
        result.sections.push_back(std::move(s));
    }
    result.budget.total_new_frames_upper_bound = prior_max;
    return result;
}

void append_raw(std::vector<std::int32_t> & prefix, const std::vector<std::int32_t> & raw) {
    for (auto code : raw) prefix.push_back(yue2::kCodecOffset + code);
}

} // namespace

std::string sha256_bytes(const std::string & bytes) {
    return digest(std::vector<std::uint8_t>(bytes.begin(), bytes.end()));
}

std::string sha256_ids(const std::vector<std::int32_t> & ids) {
    std::vector<std::uint8_t> bytes;
    bytes.reserve(ids.size() * 4);
    for (auto id : ids) {
        const auto value = static_cast<std::uint32_t>(id);
        for (unsigned shift = 0; shift < 32; shift += 8) bytes.push_back(static_cast<std::uint8_t>(value >> shift));
    }
    return digest(bytes);
}

std::string sha256_file(const std::string & path) {
    std::ifstream stream(path,std::ios::binary);
    if (!stream) throw std::runtime_error("cannot read hash input: " + path);
    Sha256 state;
    std::array<std::uint8_t,1024*1024> buffer{};
    while (stream) {
        stream.read(reinterpret_cast<char *>(buffer.data()),static_cast<std::streamsize>(buffer.size()));
        state.update(buffer.data(),static_cast<std::size_t>(stream.gcount()));
    }
    if (!stream.eof()) throw std::runtime_error("failed reading hash input: " + path);
    return state.finish();
}

Preflight preflight(const Request & request, const yue2::TextTokenizer & tokenizer) {
    return prepare(request, tokenizer).budget;
}

Result generate_sections(const Request & request, const yue2::TextTokenizer & tokenizer,
                         yue2::AutoregressiveModel & model, const Control & control) {
    // Critical: preparation of ALL future contexts completes before any call
    // to generate, generate_cfg, logits, or create_session.
    auto prepared = prepare(request, tokenizer);
    Result result;
    result.preflight = prepared.budget;
    result.new_raw_codec_ids.reserve(prepared.budget.total_new_frames_upper_bound);
    const auto primary_hash = sha256_ids(request.primary.raw_codec_ids);
    for (std::size_t i=0; i<prepared.sections.size(); ++i) {
        if (control.should_cancel && control.should_cancel()) throw std::runtime_error("source-developed semantic generation cancelled");
        auto & p = prepared.sections[i];
        SectionResult section;
        auto & r = section.receipt;
        r.id = request.sections[i].id;
        r.control_text = p.song.style;
        r.control_text_sha256 = sha256_bytes(r.control_text);
        r.native_style_sha256 = sha256_bytes(request.sections[i].native_style);
        for (const auto & id : request.sections[i].observation_ids) {
            for (const auto & observation : request.reference.observations) {
                if (observation.id == id) r.reference_observations.push_back(observation);
            }
        }
        r.evidence_receipt_sha256 = request.reference.evidence_receipt_sha256;
        r.primary_content_sha256 = request.primary.source.content_sha256;
        r.primary_encoder_coverage_receipt_sha256 = request.primary.encoder_coverage_receipt_sha256;
        r.reference_content_sha256 = request.reference.source.content_sha256;
        r.semantic_model = request.semantic_model;
        r.primary_raw_codes_sha256 = primary_hash;
        r.prior_new_raw_codes_sha256 = sha256_ids(result.new_raw_codec_ids);
        r.seed = p.song.seed;
        r.positive_text_prefix_tokens = p.positive.size();
        r.negative_text_prefix_tokens = p.negative.size();
        r.full_source_tokens = request.primary.raw_codec_ids.size();
        r.prior_new_tokens = result.new_raw_codec_ids.size();
        section.positive_prefix_ids = std::move(p.positive);
        append_raw(section.positive_prefix_ids, request.primary.raw_codec_ids);
        append_raw(section.positive_prefix_ids, result.new_raw_codec_ids);
        if (prepared.budget.classifier_free_guidance) {
            section.negative_prefix_ids = std::move(p.negative);
            // Same complete source and previously generated music on BOTH CFG
            // branches, exactly as the pinned native generation pipeline does.
            append_raw(section.negative_prefix_ids, request.primary.raw_codec_ids);
            append_raw(section.negative_prefix_ids, result.new_raw_codec_ids);
        }
        r.positive_prefill_tokens = section.positive_prefix_ids.size();
        r.negative_prefill_tokens = section.negative_prefix_ids.size();
        r.positive_prefix_ids_sha256 = sha256_ids(section.positive_prefix_ids);
        r.negative_prefix_ids_sha256 = section.negative_prefix_ids.empty() ? "" : sha256_ids(section.negative_prefix_ids);
        r.classifier_free_guidance = prepared.budget.classifier_free_guidance;
        r.guidance_scale = request.guidance_scale;
        r.prefill_chunk_tokens = request.prefill_chunk_tokens;
        auto sampling = request.sampling;
        sampling.max_tokens = request.sections[i].max_new_frames;
        // Non-final boundaries are deliberate codec budgets, not MUSIC_END.
        // All whole-reference controls must be reached. Only the final section
        // may accept MUSIC_END, after its explicitly requested codec minimum.
        sampling.min_tokens = i+1 < prepared.sections.size() ? sampling.max_tokens : request.sections[i].min_new_frames;
        r.effective_min_tokens = sampling.min_tokens;
        r.effective_max_tokens = sampling.max_tokens;
        yue2::AutoregressiveControl native_control;
        native_control.should_cancel = control.should_cancel;
#ifdef SERVICEROAD_YUE2_BOUNDED_PREFILL
        native_control.prefill_chunk_tokens = request.prefill_chunk_tokens;
        native_control.on_prefill_progress = [&, i](std::uint32_t n, std::uint32_t total) {
            r.prefill_progress_trace.push_back({n,total});
            if (control.on_prefill_progress) control.on_prefill_progress(i, n, total);
        };
#endif
        if (control.on_progress) native_control.on_progress = [&, i](std::uint32_t n, std::uint32_t total) {
            control.on_progress(i, n, total);
        };
        const auto generated = r.classifier_free_guidance
            ? model.generate_cfg(section.positive_prefix_ids, section.negative_prefix_ids,
                sampling, yue2::AutoregressivePhase::semantic, request.guidance_scale, r.seed, native_control)
            : model.generate(section.positive_prefix_ids, sampling,
                yue2::AutoregressivePhase::semantic, r.seed, native_control);
        if (generated.tokens.size() < sampling.min_tokens || generated.tokens.size() > sampling.max_tokens ||
            (generated.reached_end && generated.tokens.size() >= sampling.max_tokens) ||
            (!generated.reached_end && generated.tokens.size() != sampling.max_tokens)) {
            throw std::runtime_error("native semantic result contradicts its budget/end-token contract");
        }
        section.sampled_vocabulary_ids = generated.tokens;
        for (auto token : generated.tokens) {
            if (token < yue2::kCodecOffset || token >= yue2::kCodecOffset + yue2::kCodecSize) {
                throw std::runtime_error("native semantic result contains a non-codec vocabulary ID");
            }
            section.new_raw_codec_ids.push_back(token - yue2::kCodecOffset);
        }
        result.new_raw_codec_ids.insert(result.new_raw_codec_ids.end(),
            section.new_raw_codec_ids.begin(), section.new_raw_codec_ids.end());
        r.sampled_vocabulary_ids_sha256 = sha256_ids(section.sampled_vocabulary_ids);
        r.new_raw_codes_sha256 = sha256_ids(section.new_raw_codec_ids);
        r.cumulative_new_raw_codes_sha256 = sha256_ids(result.new_raw_codec_ids);
        r.generated_codec_frames = section.new_raw_codec_ids.size();
        r.cumulative_generated_codec_frames = result.new_raw_codec_ids.size();
        r.reached_music_end = generated.reached_end;
        r.codec_budget_boundary = !generated.reached_end;
        result.sections.push_back(std::move(section));
        if (control.on_section) control.on_section(result.sections.back(), result.new_raw_codec_ids);
    }
    return result;
}

} // namespace service_road::source_developed
