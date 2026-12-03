// Private file-job command. The trusted runner owns request/model hashes,
// attempt isolation, deadline enforcement, and receipt publication.
// This target is separate from the historical reconstruction executable.
#include "yue2/audio.h"
#include "yue2/generation_pipeline.h"
#include "yue2/mert2_encoder.h"
#include "yue2/runtime_info.h"
#include "yue2/tokenizer.h"
#include "json.h"
#include <algorithm>
#include <cmath>
#include <csignal>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iomanip>
#include <sstream>
#include <locale>
#include <iterator>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>
namespace fs = std::filesystem;
namespace json = yue2::server::json;
using json::Value;
namespace {
constexpr std::uint32_t context_limit = 24576;
volatile std::sig_atomic_t stopped = 0;
void stop_signal(int) { stopped = 1; }
void require(bool ok, const std::string & message) { if (!ok) throw std::invalid_argument(message); }
const Value & field(const Value & object, const char * key) {
    const auto * value = object.find(key);
    require(value != nullptr && value->type != json::Type::null, std::string("missing ") + key);
    return *value;
}
std::uint32_t u32(const Value & object, const char * key) {
    require(field(object, key).type == json::Type::number, std::string(key) + " must be a JSON integer");
    return json::u32(object, key, 0);
}
double number(const Value & object, const char * key) { field(object, key); return json::number(object, key, 0); }
std::string string(const Value & object, const char * key) { field(object, key); return json::string(object, key); }
bool boolean(const Value & object, const char * key) { field(object, key); return json::boolean(object, key, false); }
std::string read_text(const fs::path & path) {
    require(!fs::is_symlink(path) && fs::is_regular_file(path), "input must be a regular nonsymlink file");
    std::ifstream input(path, std::ios::binary);
    require(static_cast<bool>(input), "could not open input");
    return {std::istreambuf_iterator<char>(input), {}};
}
void write_text(const fs::path & path, const std::string & text) {
    require(!fs::exists(path), "refusing to overwrite an artifact");
    std::ofstream out(path, std::ios::binary);
    if (!out.write(text.data(), static_cast<std::streamsize>(text.size()))) throw std::runtime_error("artifact write failed");
}
template<class T> void write_vector(const fs::path & path, const std::vector<T> & values) {
    // The deployment boundary is little-endian, matching all pinned runtimes.
    const std::uint16_t endian = 1;
    require(*reinterpret_cast<const unsigned char *>(&endian) == 1, "little-endian host required");
    require(!fs::exists(path), "refusing to overwrite an artifact");
    std::ofstream out(path, std::ios::binary);
    if (!out.write(reinterpret_cast<const char *>(values.data()), static_cast<std::streamsize>(values.size() * sizeof(T))))
        throw std::runtime_error("artifact write failed");
}
Value obj() { Value result; result.type = json::Type::object; return result; }
Value val(const std::string & s) { Value result; result.type=json::Type::string; result.text=s; return result; }
Value val(bool v) { Value result; result.type=json::Type::boolean; result.boolean=v; return result; }
Value val(double v) {
    require(std::isfinite(v), "nonfinite receipt number");
    Value result; result.type=json::Type::number; std::ostringstream out; out.imbue(std::locale::classic());
    out << std::setprecision(std::numeric_limits<double>::max_digits10) << v; result.text=out.str(); return result;
}
Value integer(std::uint64_t v) { Value result; result.type=json::Type::number; std::ostringstream out; out.imbue(std::locale::classic());
    out << std::setprecision(std::numeric_limits<double>::max_digits10) << v; result.text=out.str(); return result; }
yue2::GenerationSampling sampling(const Value & input) {
    yue2::GenerationSampling s;
    s.temperature=static_cast<float>(number(input,"temperature")); s.top_p=static_cast<float>(number(input,"topP"));
    s.top_k=u32(input,"topK"); s.repetition_penalty=static_cast<float>(number(input,"repetitionPenalty"));
    s.penalty_window=u32(input,"penaltyWindow"); s.min_tokens=u32(input,"minTokens"); s.max_tokens=u32(input,"maxTokens");
    require(std::isfinite(s.temperature) && s.temperature>=0 && s.temperature<=5 && s.top_p>0 && s.top_p<=1 &&
        s.top_k>0 && std::isfinite(s.repetition_penalty) && s.repetition_penalty>0 &&
        s.penalty_window>=1 && s.penalty_window<=100 && s.min_tokens<=s.max_tokens &&
        s.max_tokens>0 && s.max_tokens<context_limit, "invalid native sampling settings");
    return s;
}
Value sampling_json(const yue2::GenerationSampling & s) {
    auto v=obj(); v.object={{"temperature",val(double(s.temperature))},{"topP",val(double(s.top_p))},
        {"topK",integer(s.top_k)},{"repetitionPenalty",val(double(s.repetition_penalty))},
        {"penaltyWindow",integer(s.penalty_window)},{"minTokens",integer(s.min_tokens)},{"maxTokens",integer(s.max_tokens)}}; return v;
}
const char * stage_name(yue2::GenerationStage stage) {
    switch(stage) { case yue2::GenerationStage::abc:return "abc"; case yue2::GenerationStage::semantic:return "semantic";
      case yue2::GenerationStage::flow:return "flow"; case yue2::GenerationStage::decode:return "decode";
      case yue2::GenerationStage::complete:return "complete"; }
    return "unknown";
}
void finite(const std::vector<float> & values, const char * label) {
    for(float value:values) require(std::isfinite(value), std::string(label)+" contains nonfinite samples");
}
} // namespace
int main(int argc, char ** argv) {
    try {
        require(argc==5 && std::string(argv[1])=="--job" && std::string(argv[3])=="--models",
            "usage: yue2-continue --job SERVER_OWNED_ATTEMPT --models PINNED_MODEL_DIRECTORY");
        const fs::path root=fs::canonical(argv[2]), models=fs::canonical(argv[4]);
        require(!fs::is_symlink(root/"input") && fs::is_directory(root/"input"), "input directory is invalid");
        const auto request=json::parse(read_text(root/"request.json"));
        require(string(request,"schemaVersion")=="serviceroad.continuation.native.request.v1" &&
            string(request,"mode")=="continue_recording", "unsupported continuation request");
        const auto & runtime=field(request,"runtime"); const auto & generation=field(request,"generation");
        const auto & extension=field(request,"extension"); const auto & conditioning=field(request,"conditioning");
        const auto & source=field(request,"source");
        require(u32(runtime,"contextLength")==context_limit, "pinned context length is 24576");
        const auto device=string(runtime,"device"), attention=string(runtime,"attention");
        require(device=="cpu"||device=="cuda", "explicit cpu/cuda device required");
        require(string(runtime,"tokenizerDevice")=="cpu", "pinned tokenizer runs on CPU");
        require(attention=="eager"||attention=="flash", "explicit attention mode required");
        const auto threads=u32(runtime,"threads"); require(threads>=1&&threads<=64, "threads must be within existing runner bounds 1..64");
        require(boolean(runtime,"vaeTiled"), "pinned tiled VAE decode required");
        if(device=="cuda") {
            bool available=false; for(const auto & d:yue2::available_devices())
                if(d.backend=="CUDA"&&d.type==yue2::DeviceType::gpu) available=true;
            require(available, "CUDA GPU unavailable; automatic CPU fallback is forbidden");
        }
        std::signal(SIGTERM,stop_signal); std::signal(SIGINT,stop_signal);
        const auto cancelled=[&](){return stopped || fs::exists(root/"cancel.request");};
        const auto check_cancel=[&](){if(cancelled())throw std::runtime_error("continuation cancelled");};
        check_cancel();
        require(!fs::exists(root/"output"), "output already exists; use a fresh attempt");
        require(fs::create_directory(root/"output"), "another native invocation owns output"); const auto output=root/"output";
        const std::string abc=read_text(root/"input"/"conditioning.abc");
        require(!abc.empty() && abc.back()=='\n' && abc.find('\0')==std::string::npos, "native ABC must be nonempty, NUL-free, and end with newline");
        // App admission also checks the stricter paired Vocal/Ins dialect and
        // source/extraction clock mapping. Native inspection is independent.
        const auto input_score=yue2::inspect_abc_score(abc);
        require(input_score.bars>0, "continuation conditioning needs actual score bars");
        yue2::SongRequest song; song.style=string(request,"style"); song.lyrics=string(request,"lyrics");
        song.seed=u32(request,"seed"); song.guidance_scale=static_cast<float>(number(generation,"guidanceScale"));
        const auto symbolic=string(conditioning,"symbolicMode");
        require(symbolic=="full"||symbolic=="melody", "native continuation needs melody/full symbolic mode");
        song.symbolic_mode=symbolic=="full"?yue2::SymbolicMode::full:yue2::SymbolicMode::melody;
        const auto conditioning_mode=string(conditioning,"mode");
        if(conditioning_mode=="abc_prefix") {
            require(!boolean(conditioning,"totalScoreConfirmed"), "prefix must not claim to be complete score"); song.abc_prefix=abc;
        } else {
            require(conditioning_mode=="complete_abc" && boolean(conditioning,"totalScoreConfirmed"), "complete ABC must explicitly describe source plus extension"); song.abc=abc;
        }
        song.natural_max_seconds=number(extension,"naturalMaxSeconds"); song.target_bars=u32(extension,"targetBars");
        song.outro_bars=u32(extension,"outroBars"); song.planning_overrun=number(extension,"planningOverrun");
        song.planning_loop_bars=u32(extension,"planningLoopBars");
        const auto ending=string(extension,"endingMode"); require(ending=="natural"||ending=="outro","invalid ending mode");
        song.ending_mode=ending=="outro"?yue2::EndingMode::outro:yue2::EndingMode::natural;
        require(song.natural_max_seconds>=0 && song.planning_overrun>=0, "invalid planning ceilings");
        if(song.abc_prefix && song.target_bars) require(song.target_bars>input_score.bars, "target bars must extend beyond source score");
        // Native natural fitting floors the allowance, then retains at least
        // one complete bar. Reject an impossible positive ceiling rather than
        // silently expanding it. Supplied total scores/target bars are distinct.
        if(song.abc_prefix && !song.target_bars && song.natural_max_seconds>0)
            require(song.natural_max_seconds>=input_score.duration_seconds/input_score.bars,
                "natural continuation ceiling is shorter than one source-score bar");
        yue2::GenerationRunOptions run; run.generation.abc=sampling(field(generation,"abc"));
        run.generation.semantic=sampling(field(generation,"semantic")); run.semantic_budget_explicit=boolean(generation,"semanticBudgetExplicit");
        run.keep_models=boolean(runtime,"keepModels"); run.flow.ode_steps=u32(field(runtime,"nar"),"odeSteps");
        require(run.flow.ode_steps>0, "NAR ODE steps must be positive"); run.flow.context_length=context_limit;
        yue2::TextTokenizer tokenizer((models/"yue2-qwen.tiktoken").string());
        const auto input_abc_ids=tokenizer.encode(abc);
        const auto initial_planning=yue2::make_positive_prefix(song,tokenizer);
        const std::size_t planning_tokens=song.abc_prefix ? initial_planning.size()+input_abc_ids.size() : 0;
        if(song.abc_prefix) require(planning_tokens+run.generation.abc.max_tokens<=context_limit, "actual ABC prefix plus planning budget exceeds context; no truncation permitted");
        const auto selected_frames=u32(source,"selectedFrames");
        require(u32(source,"sampleRateHz")==48000 && selected_frames>=48000, "selected audio requires 48 kHz and at least one second, matching pinned tokenizer");
        require(u32(source,"channels")==1||u32(source,"channels")==2, "selected audio must be mono/stereo");
        require(!fs::is_symlink(root/"input"/"selected.wav"), "selected input must not be symlinked");
        const auto mono=yue2::audio::read_wav_mono_24k(root/"input"/"selected.wav");
        require(mono.sample_rate==24000 && mono.samples.size()==selected_frames/2, "canonical source-to-tokenizer sample mapping changed");
        finite(mono.samples,"tokenizer input");
        const auto expected_frames=static_cast<std::size_t>(std::llround(double(mono.samples.size())*25.0/24000));
        require(expected_frames>0 && expected_frames<context_limit, "source alone exhausts semantic context");
        // This lower bound uses actual encoded text/ABC before loading weights.
        const auto minimum_positive=yue2::make_positive_prefix(song,tokenizer,input_abc_ids);
        const auto minimum_negative=yue2::make_negative_prefix(song,tokenizer,input_abc_ids);
        require(minimum_positive.size()+expected_frames<context_limit &&
            (yue2::generation_guidance(song)==1 || minimum_negative.size()+expected_frames<context_limit), "source plus actual conditioning leaves no continuation context");
        if(song.abc && !run.semantic_budget_explicit) {
            // Complete ABC can still be fitted by targetBars inside generate.
            // Validate the exact no-model transform, not the longer input score.
            auto effective_score=input_score;
            if(song.target_bars) {
                const auto target=std::min(song.target_bars,input_score.bars);
                const auto fitted=yue2::fit_abc_score_to_bars(abc,target,std::min(song.outro_bars,target));
                effective_score=yue2::inspect_abc_score(fitted);
            }
            require(std::ceil(effective_score.duration_seconds*25)>expected_frames,
                "fitted complete ABC must cover source plus new score");
        }
        write_vector(output/"tokenizer-input-mono24.f32",mono.samples);
        std::cout << "CONTINUATION_STAGE tokenize\n" << std::flush;
        {
            yue2::mert2::EncoderOptions encoder_options; encoder_options.device="cpu"; encoder_options.threads=static_cast<int>(threads);
            yue2::mert2::Encoder encoder((models/"yue2-semantic-tokenizer-0.7B-v1.0-F16.gguf").string(),encoder_options);
            song.semantic_prefix=encoder.semantic_tokens_24k(mono.samples);
        } // Release encoder before AR/NAR allocation.
        check_cancel(); require(song.semantic_prefix.size()==expected_frames, "tokenizer frame count mismatch");
        for(auto id:song.semantic_prefix)require(id>=0&&id<yue2::kCodecSize,"invalid source semantic ID");
        write_vector(output/"source-semantic.i32",song.semantic_prefix);
        yue2::GenerationPipelineOptions pipeline_options;
        pipeline_options.autoregressive.device=device; pipeline_options.autoregressive.threads=static_cast<int>(threads);
        pipeline_options.autoregressive.flash_attention=attention=="flash";
        pipeline_options.autoregressive.lora_adapters.push_back({(models/"yue2-realaudio-nar-v9-v1.0-F16-LoRA.gguf").string(),1.0F});
        pipeline_options.vae.device=device; pipeline_options.vae.threads=static_cast<int>(threads); pipeline_options.vae.tiled=true;
        pipeline_options.generation=run.generation; pipeline_options.flow=run.flow; pipeline_options.semantic_budget_explicit=run.semantic_budget_explicit;
        yue2::GenerationControl control; control.should_cancel=cancelled;
        control.on_progress=[](auto stage,auto current,auto total){std::cout<<"CONTINUATION_PROGRESS "<<stage_name(stage)<<' '<<current<<' '<<total<<'\n'<<std::flush;};
        yue2::GenerationPipeline pipeline((models/"yue2-3.6B-v1.0-Q8_0.gguf").string(),(models/"yue2-vae-v1.0-F16.gguf").string(),(models/"yue2-qwen.tiktoken").string(),pipeline_options);
        // The actual selected audio codes, never transcription-derived codes,
        // are passed to native planning -> new AR semantics -> combined NAR/VAE.
        auto generated=pipeline.generate(song,run,control);
        check_cancel();
        const auto p=song.semantic_prefix.size(), n=generated.semantic_codec_ids.size();
        if(song.abc && !run.semantic_budget_explicit)
            require(std::ceil(generated.score_duration_seconds*25)>p,
                "actual complete score does not cover source plus extension");
        require(generated.semantic_prefix_frames==p && n>p, "native continuation must generate at least one new semantic frame");
        require(std::equal(song.semantic_prefix.begin(),song.semantic_prefix.end(),generated.semantic_codec_ids.begin()), "source semantic prefix changed");
        for(auto id:generated.semantic_codec_ids) require(id>=0&&id<yue2::kCodecSize,"invalid combined semantic ID");
        require(generated.latents.size()==64*n,"latent shape mismatch"); finite(generated.latents,"latents");
        require(generated.audio.sample_rate==48000 && generated.audio.channels==2 &&
            generated.audio.interleaved_samples.size()==2*(1920*n-64), "decoded audio violates pinned lattice law");
        finite(generated.audio.interleaved_samples,"full audio");
        const auto positive=yue2::make_positive_prefix(song,tokenizer,generated.abc_token_ids);
        const auto negative=yue2::make_negative_prefix(song,tokenizer,generated.abc_token_ids);
        require(positive.size()+n<=context_limit && positive.size()+3<context_limit &&
            (yue2::generation_guidance(song)==1||negative.size()+n<=context_limit),"actual score/source/output exceed native context");
        const auto start=1920*p, end=1920*n-64;
        const std::vector<float> suffix(generated.audio.interleaved_samples.begin()+static_cast<std::ptrdiff_t>(2*start),generated.audio.interleaved_samples.end());
        write_vector(output/"semantic.i32",generated.semantic_codec_ids); write_vector(output/"latent.f32",generated.latents);
        write_vector(output/"abc-tokens.i32",generated.abc_token_ids); write_text(output/"conditioning.abc",generated.abc);
        yue2::audio::write_wav_float(output/"full.wav",generated.audio.interleaved_samples,48000,2);
        yue2::audio::write_wav_float(output/"suffix.wav",suffix,48000,2);
        auto result=obj(); result.object={{"schemaVersion",val(std::string("serviceroad.continuation.native.result.v1"))},
            {"mode",val(std::string("continue_recording"))},{"jobId",val(string(request,"jobId"))},{"sourcePrefixFrames",integer(p)},
            {"totalSemanticFrames",integer(n)},{"newSemanticFrames",integer(n-p)},{"prefixCodeEquality",val(true)},{"latentFloats",integer(64*n)}};
        auto full=obj(); full.object={{"sampleRateHz",integer(48000)},{"channels",integer(2)},{"sampleCount",integer(end)}};result.object["full"]=full;
        auto suffix_info=full; suffix_info.object["sampleCount"]=integer(end-start);suffix_info.object["startFrame"]=integer(start);suffix_info.object["endFrame"]=integer(end);result.object["suffix"]=suffix_info;
        auto abc_info=obj();abc_info.object={{"scoreBars",integer(generated.score_bars)},{"scoreDurationSeconds",val(generated.score_duration_seconds)},
            {"truncated",val(generated.abc_truncated)},{"repaired",val(generated.abc_repaired)},
            {"inputPrefixBytePreserved",val(generated.abc.compare(0,abc.size(),abc)==0)},
            {"inputScoreBars",integer(input_score.bars)},{"inputScoreDurationSeconds",val(input_score.duration_seconds)},
            {"transformationsPossible",val(true)}};result.object["abc"]=abc_info;
        const std::string budget_basis = run.semantic_budget_explicit ? "explicit-semantic-budget-v1" :
            song.abc_prefix ? "abc-prefix-added-bars-final-clock-v1" : "complete-total-score-v1";
        auto semantic=obj();semantic.object={{"budget",integer(generated.semantic_budget)},
            {"minimum",integer(generated.semantic_minimum)},{"budgetBasis",val(budget_basis)},
            {"truncated",val(generated.semantic_truncated)}};result.object["semantic"]=semantic;
        auto context=obj();context.object={{"limit",integer(context_limit)},{"planningPrefixTokens",integer(planning_tokens)},
            {"positivePrefixTokens",integer(positive.size())},{"negativePrefixTokens",integer(negative.size())},
            {"sourcePrefixFrames",integer(p)},{"flowChunkFrames",integer((context_limit-positive.size()-3)/2)}};result.object["context"]=context;
        auto effective=obj(), effective_generation=generation;
        auto actual_semantic=run.generation.semantic; actual_semantic.max_tokens=generated.semantic_budget;
        actual_semantic.min_tokens=generated.semantic_minimum;
        effective_generation.object["abc"]=sampling_json(run.generation.abc);effective_generation.object["semantic"]=sampling_json(actual_semantic);
        effective_generation.object["guidanceScale"]=val(double(yue2::generation_guidance(song)));
        effective.object={{"generation",effective_generation},{"runtime",runtime},{"extension",extension},{"seed",integer(song.seed)}};
        result.object["effective"]=effective;
        result.object["contextBudgetAdjusted"]=val(run.semantic_budget_explicit&&generated.semantic_budget!=run.generation.semantic.max_tokens);
        check_cancel();write_text(output/"native-result.json",json::stringify(result)+"\n");return 0;
    } catch(const std::exception & error) {std::cerr<<"CONTINUATION_ERROR "<<error.what()<<'\n';return 2;}
}
