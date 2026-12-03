// TEST DOUBLE ONLY. Deterministic fake token generation is NOT NN inference.
#include "stub_model.h"
#include <random>
#include <stdexcept>

namespace test_stub {
std::vector<Call> calls;
bool natural_final=false, bad_token=false, short_result=false, premature_end=false;
void reset() { calls.clear(); natural_final=bad_token=short_result=premature_end=false; }
yue2::AutoregressiveResult fake(const std::vector<std::int32_t> & positive,
    const std::vector<std::int32_t> & negative, const yue2::GenerationSampling & sampling,
    yue2::AutoregressivePhase phase, float guidance, std::uint64_t seed,
    const yue2::AutoregressiveControl & control) {
    if (phase != yue2::AutoregressivePhase::semantic || positive.size()+sampling.max_tokens>24576 ||
        (!negative.empty() && negative.size()+sampling.max_tokens>24576)) throw std::runtime_error("invalid stub call");
    std::uint32_t chunk=0;
#ifdef SERVICEROAD_YUE2_BOUNDED_PREFILL
    chunk=control.prefill_chunk_tokens;
    if (control.on_prefill_progress) {
        control.on_prefill_progress(static_cast<std::uint32_t>(positive.size()), static_cast<std::uint32_t>(positive.size()));
    }
#endif
    calls.push_back({positive,negative,sampling,seed,guidance,chunk});
    std::uint64_t mix=seed;
    for (auto token : positive) mix=(mix ^ static_cast<std::uint32_t>(token))*1099511628211ULL;
    for (auto token : negative) mix=(mix ^ static_cast<std::uint32_t>(token))*1099511628211ULL;
    std::mt19937_64 random(mix);
    yue2::AutoregressiveResult out;
    const bool natural=natural_final && sampling.min_tokens<sampling.max_tokens;
    const auto count=natural ? sampling.min_tokens : sampling.max_tokens;
    for (std::uint32_t i=0; i<count; ++i) {
        if (control.should_cancel && control.should_cancel()) throw std::runtime_error("stub cancelled");
        out.tokens.push_back(yue2::kCodecOffset+static_cast<std::int32_t>(random()%yue2::kCodecSize));
        if (control.on_progress) control.on_progress(i+1,sampling.max_tokens);
    }
    out.reached_end=natural || premature_end;
    if (bad_token) out.tokens[0]=yue2::kMusicEndToken;
    if (short_result) out.tokens.pop_back();
    return out;
}
}

namespace yue2 {
AutoregressiveModel::AutoregressiveModel(const std::string &, const AutoregressiveOptions &) {}
AutoregressiveModel::~AutoregressiveModel()=default;
AutoregressiveResult AutoregressiveModel::generate(const std::vector<std::int32_t> & p,
    const GenerationSampling & s, AutoregressivePhase phase, std::uint64_t seed,
    const AutoregressiveControl & c) { return test_stub::fake(p,{},s,phase,1.0F,seed,c); }
AutoregressiveResult AutoregressiveModel::generate_cfg(const std::vector<std::int32_t> & p,
    const std::vector<std::int32_t> & n, const GenerationSampling & s,
    AutoregressivePhase phase, float guidance, std::uint64_t seed,
    const AutoregressiveControl & c) { return test_stub::fake(p,n,s,phase,guidance,seed,c); }
}
