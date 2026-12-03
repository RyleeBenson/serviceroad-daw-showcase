#pragma once
#include "yue2/autoregressive.h"
namespace test_stub {
struct Call {
    std::vector<std::int32_t> positive, negative;
    yue2::GenerationSampling sampling;
    std::uint64_t seed;
    float guidance;
    std::uint32_t prefill_chunk;
};
extern std::vector<Call> calls;
extern bool natural_final, bad_token, short_result, premature_end;
void reset();
}
