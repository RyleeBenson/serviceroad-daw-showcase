// Metadata-only diagnostic: no HTDemucsPipeline, graph, forward pass or audio.
#include "engine/models/demucs/assets.h"
#include <iostream>
#include <stdexcept>

int main(int argc, char **argv) {
    try {
        if (argc != 3) throw std::runtime_error("require four-stem and six-stem GGUF paths");
        const auto four = engine::models::demucs::load_htdemucs_assets(argv[1], "htdemucs");
        const auto six = engine::models::demucs::load_htdemucs_assets(argv[2], "htdemucs_6stems");
        if (four->submodels.size() != 1 || six->submodels.size() != 1)
            throw std::runtime_error("unexpected submodel count");
        const auto &a = four->submodels.front()->config;
        const auto &b = six->submodels.front()->config;
        const std::vector<std::string> four_sources{"drums", "bass", "other", "vocals"};
        const std::vector<std::string> six_sources{"drums", "bass", "other", "vocals", "guitar", "piano"};
        if (a.sources != four_sources || b.sources != six_sources)
            throw std::runtime_error("wrong exact source order");
        if (!a.has_channel_sampler || a.bottom_channels != 512 || a.transformer_heads != 8)
            throw std::runtime_error("four-stem transformer configuration regressed");
        if (b.has_channel_sampler || b.bottom_channels != 384 || b.transformer_heads != 8)
            throw std::runtime_error("six-stem zero-bottom-channel handling failed");
        if (a.sample_rate != 44100 || b.sample_rate != 44100 || a.audio_channels != 2 || b.audio_channels != 2)
            throw std::runtime_error("unexpected audio geometry");
        std::cout << "{\"fourSources\":4,\"sixSources\":6,\"fourBottomChannels\":512,\"sixBottomChannels\":384,\"fourHasChannelSampler\":true,\"sixHasChannelSampler\":false,\"fourHeadDim\":64,\"sixHeadDim\":48,\"sampleRateHz\":44100,\"channels\":2,\"inference\":false,\"passed\":true}\n";
        return 0;
    } catch (const std::exception &e) {
        std::cerr << "demucs metadata validation failed: " << e.what() << '\n';
        return 2;
    }
}
