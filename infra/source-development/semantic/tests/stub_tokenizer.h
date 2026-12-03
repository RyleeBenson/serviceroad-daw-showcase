#pragma once
// TEST DOUBLE ONLY. No real tokenization, neural weights, or inference.
#include <cstdint>
#include <string>
#include <vector>
namespace yue2 {
class TextTokenizer {
public:
    explicit TextTokenizer(const std::string & = {}) {}
    bool inject_special = false;
    std::size_t negative_padding = 0;
    std::vector<std::int32_t> encode(const std::string & text) const {
        if (inject_special) return {151851};
        std::vector<std::int32_t> result;
        for (unsigned char c : text) result.push_back(100 + c);
        if (text.find("[Tags]") == std::string::npos) result.insert(result.end(), negative_padding, 42);
        return result;
    }
};
}
