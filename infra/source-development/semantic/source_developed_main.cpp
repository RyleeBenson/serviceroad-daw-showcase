// A local experimental executable. No network, account, deployment, source
// cropping, acoustic rendering, or model download behavior is implemented.
#include "source_developed_sections.h"
#include "yue2/tokenizer.h"
#include <filesystem>
#include <cerrno>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <fcntl.h>
#include <unistd.h>

namespace sd=service_road::source_developed;
namespace fs=std::filesystem;
namespace {
void require(bool ok,const std::string & error) { if (!ok) throw std::runtime_error(error); }
std::string quote(const std::string & s) {
    std::ostringstream out; out << '"';
    for (unsigned char c:s) {
        if (c=='"' || c=='\\') out << '\\' << c;
        else if (c<32) out << "\\u00" << std::hex << std::setw(2) << std::setfill('0') << static_cast<unsigned>(c) << std::dec;
        else out << c;
    }
    out << '"'; return out.str();
}
fs::path input_path(const fs::path & root,const std::string & name) {
    fs::path p(name);
    require(!p.empty() && !p.is_absolute(),"manifest artifact paths must be relative");
    auto resolved=fs::canonical(root/p);
    auto relative=resolved.lexically_relative(fs::canonical(root));
    require(!relative.empty() && *relative.begin()!="..","manifest artifact escapes its directory");
    return resolved;
}
std::string read_text(const fs::path & root,const std::string & name) {
    auto p=input_path(root,name);
    require(fs::file_size(p)<=65536,"manifest text artifact is too large");
    std::ifstream in(p,std::ios::binary);
    require(static_cast<bool>(in),"cannot read text artifact");
    return std::string(std::istreambuf_iterator<char>(in),{});
}
void expect(std::istream & in,const char * expected) {
    std::string actual; in >> actual;
    require(in && actual==expected,std::string("manifest expected record: ")+expected);
}
std::string text_path(std::istream & in,const fs::path & root) {
    std::string path; in >> std::quoted(path); require(static_cast<bool>(in),"invalid quoted artifact path");
    return read_text(root,path);
}
std::vector<std::int32_t> read_ids(const fs::path & path) {
    const auto bytes=fs::file_size(path);
    require(bytes>0 && bytes%4==0 && bytes<=4*sd::context_tokens,"invalid semantic.i32 size");
    std::ifstream in(path,std::ios::binary);
    std::vector<std::int32_t> result;
    for (std::uintmax_t i=0;i<bytes/4;++i) {
        std::uint32_t value=0;
        for (unsigned shift=0;shift<32;shift+=8) {
            const auto c=in.get(); require(c!=EOF,"truncated semantic.i32");
            value|=static_cast<std::uint32_t>(static_cast<unsigned char>(c))<<shift;
        }
        require(value<32768,"semantic.i32 contains vocabulary IDs or invalid raw codes");
        result.push_back(static_cast<std::int32_t>(value));
    }
    return result;
}
sd::Request read_manifest(const fs::path & path) {
    require(fs::file_size(path)<=1024*1024,"manifest too large");
    std::ifstream in(path);
    require(static_cast<bool>(in),"cannot read manifest");
    auto root=fs::absolute(path).parent_path();
    sd::Request r;
    expect(in,"SERVICEROAD_SOURCE_DEVELOPED_V1");
    expect(in,"style"); r.overall_style=text_path(in,root);
    expect(in,"primary");
    std::string codes_hash,codes_path;
    auto & p=r.primary;
    in >> std::quoted(p.source.asset_id) >> p.source.content_sha256 >> p.source.sample_rate >> p.source.decoded_frames
       >> p.encoder_frames_24khz >> p.covered_begin_frame >> p.covered_end_frame
       >> p.encoder_pcm_sha256 >> p.encoder_coverage_receipt_sha256 >> codes_hash >> std::quoted(codes_path);
    require(static_cast<bool>(in),"invalid primary record");
    auto cp=input_path(root,codes_path);
    require(sd::sha256_file(cp.string())==codes_hash,"semantic.i32 content hash mismatch");
    p.raw_codec_ids=read_ids(cp);
    require(sd::sha256_ids(p.raw_codec_ids)==codes_hash,"loaded semantic IDs differ from the bound artifact hash");
    expect(in,"reference");
    auto & reference=r.reference;
    in >> std::quoted(reference.source.asset_id) >> reference.source.content_sha256 >> reference.source.sample_rate
       >> reference.source.decoded_frames >> reference.evidence_receipt_sha256;
    require(static_cast<bool>(in),"invalid reference record");
    expect(in,"models");
    in >> r.semantic_model.checkpoint_sha256 >> r.semantic_model.tokenizer_sha256 >> r.semantic_model.native_source_commit;
    require(static_cast<bool>(in),"invalid models record");
    expect(in,"sampling");
    in >> r.seed >> r.guidance_scale >> r.prefill_chunk_tokens >> r.sampling.temperature >> r.sampling.top_p
       >> r.sampling.top_k >> r.sampling.repetition_penalty >> r.sampling.penalty_window;
    require(static_cast<bool>(in),"invalid sampling record");
    expect(in,"observations"); std::size_t count=0; in >> count;
    require(in && count>0 && count<=4096,"invalid observation count");
    for (std::size_t i=0;i<count;++i) {
        expect(in,"observation"); sd::ReferenceObservation o;
        in >> std::quoted(o.id) >> o.begin_frame >> o.end_frame;
        o.evidence_excerpt=text_path(in,root); o.uncertainty=text_path(in,root);
        reference.observations.push_back(std::move(o));
    }
    expect(in,"sections"); in >> count;
    require(in && count>0 && count<=sd::context_tokens,"invalid section count");
    for (std::size_t i=0;i<count;++i) {
        expect(in,"section"); sd::Section s; std::size_t links=0;
        in >> std::quoted(s.id) >> s.min_new_frames >> s.max_new_frames;
        s.native_style=text_path(in,root);
        in >> links; require(in && links>0 && links<=reference.observations.size(),"invalid observation link count");
        for (std::size_t j=0;j<links;++j) { std::string id; in >> std::quoted(id); s.observation_ids.push_back(id); }
        require(static_cast<bool>(in),"invalid section record");
        r.sections.push_back(std::move(s));
    }
    expect(in,"end");
    std::string extra; require(!(in>>extra),"unexpected data after manifest end");
    return r;
}
void write_bytes(const fs::path & path,const std::string & data) {
    const auto partial=path.string()+".partial";
    const int fd=::open(partial.c_str(),O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0600);
    require(fd>=0,"cannot exclusively create partial output: "+std::string(std::strerror(errno)));
    std::size_t offset=0;
    while (offset<data.size()) {
        const auto written=::write(fd,data.data()+offset,data.size()-offset);
        if (written<0 && errno==EINTR) continue;
        if (written<=0) { ::close(fd); throw std::runtime_error("output write failed; partial artifact retained"); }
        offset+=static_cast<std::size_t>(written);
    }
    if (::fsync(fd)!=0) { ::close(fd); throw std::runtime_error("output sync failed; partial artifact retained"); }
    require(::close(fd)==0,"output close failed; partial artifact retained");
    // Same-directory hard-link publication is atomic and fails with EEXIST.
    // Unlike rename(), it cannot overwrite an existing final file/symlink.
    const auto linked=::link(partial.c_str(),path.c_str());
    require(linked==0,"cannot publish output without overwrite: "+std::string(std::strerror(errno)));
    require(::unlink(partial.c_str())==0,"output published but partial-name cleanup failed");
}
void write_ids(const fs::path & path,const std::vector<std::int32_t> & ids) {
    std::string bytes; bytes.reserve(ids.size()*4);
    for (auto id:ids) for (unsigned shift=0;shift<32;shift+=8) bytes.push_back(static_cast<char>(static_cast<std::uint32_t>(id)>>shift));
    write_bytes(path,bytes);
}
std::string preflight_json(const sd::Preflight & p) {
    std::ostringstream out;
    out << "{\"status\":\"preflight_only_not_inference\",\"prefixCacheReusePermitted\":false,\"newFramesMax\":" << p.total_new_frames_upper_bound
        << ",\"totalPrefillTokensUpperBound\":" << p.total_prefill_tokens_upper_bound
        << ",\"totalSourceTokensRefed\":" << p.total_source_tokens_refed
        << ",\"totalSampleStepsUpperBound\":" << p.total_sample_steps_upper_bound
        << ",\"totalBranchSampleStepsUpperBound\":" << p.total_branch_sample_steps_upper_bound
        << ",\"runtimeCostOrVramPrediction\":false,\"sections\":[";
    for (std::size_t i=0;i<p.sections.size();++i) {
        if (i) out << ',';
        const auto & s=p.sections[i];
        out << "{\"id\":" << quote(s.id) << ",\"seed\":" << s.seed
            << ",\"positiveTextPrefixTokens\":" << s.positive_text_prefix_tokens << ",\"negativeTextPrefixTokens\":" << s.negative_text_prefix_tokens
            << ",\"fullSourceTokens\":" << s.full_source_tokens << ",\"priorNewTokensUpperBound\":" << s.prior_new_tokens_upper_bound
            << ",\"positivePrefillTokensUpperBound\":" << s.positive_prefill_tokens_upper_bound
            << ",\"negativePrefillTokensUpperBound\":" << s.negative_prefill_tokens_upper_bound
            << ",\"positiveContextTokensUpperBound\":" << s.positive_context_tokens_upper_bound
            << ",\"negativeContextTokensUpperBound\":" << s.negative_context_tokens_upper_bound
            << ",\"maxNewFrames\":" << s.max_new_frames << '}';
    }
    out << "]}\n"; return out.str();
}
std::string receipt_json(const sd::SectionReceipt & r) {
    std::ostringstream out;
    out << std::setprecision(std::numeric_limits<float>::max_digits10);
    out << "{\"sectionId\":" << quote(r.id)
        << ",\"controlClaim\":\"prompt_conditioned_best_effort\",\"timingClaim\":\"codec_clock_not_exact_musical_onsets\""
        << ",\"operation\":\"experimental_causal_full_source_prefix_new_semantics\",\"trainedReferenceChannel\":false"
        << ",\"musicalQualification\":false,\"sourceCodesInOutput\":0,\"semanticLoraAdapters\":[]"
        << ",\"controlText\":" << quote(r.control_text) << ",\"controlTextSha256\":" << quote(r.control_text_sha256)
        << ",\"nativeStyleSha256\":" << quote(r.native_style_sha256)
        << ",\"primaryContentSha256\":" << quote(r.primary_content_sha256)
        << ",\"primaryCoverageReceiptSha256\":" << quote(r.primary_encoder_coverage_receipt_sha256)
        << ",\"referenceContentSha256\":" << quote(r.reference_content_sha256)
        << ",\"evidenceReceiptSha256\":" << quote(r.evidence_receipt_sha256)
        << ",\"primaryRawCodesSha256\":" << quote(r.primary_raw_codes_sha256)
        << ",\"priorNewRawCodesSha256\":" << quote(r.prior_new_raw_codes_sha256)
        << ",\"positivePrefixIdsSha256\":" << quote(r.positive_prefix_ids_sha256)
        << ",\"negativePrefixIdsSha256\":" << quote(r.negative_prefix_ids_sha256)
        << ",\"sampledVocabularyIdsSha256\":" << quote(r.sampled_vocabulary_ids_sha256)
        << ",\"newRawCodesSha256\":" << quote(r.new_raw_codes_sha256)
        << ",\"cumulativeNewRawCodesSha256\":" << quote(r.cumulative_new_raw_codes_sha256)
        << ",\"semanticCheckpointSha256\":" << quote(r.semantic_model.checkpoint_sha256)
        << ",\"tokenizerSha256\":" << quote(r.semantic_model.tokenizer_sha256)
        << ",\"nativeSourceCommit\":" << quote(r.semantic_model.native_source_commit)
        << ",\"seed\":" << r.seed << ",\"guidanceScale\":" << r.guidance_scale
        << ",\"prefillChunkTokens\":" << r.prefill_chunk_tokens
        << ",\"positiveTextPrefixTokens\":" << r.positive_text_prefix_tokens
        << ",\"negativeTextPrefixTokens\":" << r.negative_text_prefix_tokens
        << ",\"fullSourceTokens\":" << r.full_source_tokens << ",\"priorNewTokens\":" << r.prior_new_tokens
        << ",\"positivePrefillTokens\":" << r.positive_prefill_tokens << ",\"negativePrefillTokens\":" << r.negative_prefill_tokens
        << ",\"generatedCodecFrames\":" << r.generated_codec_frames << ",\"cumulativeGeneratedCodecFrames\":" << r.cumulative_generated_codec_frames
        << ",\"effectiveMinTokens\":" << r.effective_min_tokens << ",\"effectiveMaxTokens\":" << r.effective_max_tokens
        << ",\"reachedMusicEnd\":" << (r.reached_music_end ? "true":"false")
        << ",\"codecBudgetBoundary\":" << (r.codec_budget_boundary ? "true":"false") << ",\"prefillProgressTrace\":[";
    for (std::size_t i=0;i<r.prefill_progress_trace.size();++i) {
        if (i) out << ',';
        const auto & event=r.prefill_progress_trace[i];
        out << "{\"consumed\":" << event.consumed << ",\"total\":" << event.total << '}';
    }
    out << "],\"observations\":[";
    for (std::size_t i=0;i<r.reference_observations.size();++i) {
        if (i) out << ',';
        const auto & o=r.reference_observations[i];
        out << "{\"id\":" << quote(o.id) << ",\"startSample\":" << o.begin_frame << ",\"endSample\":" << o.end_frame
            << ",\"evidenceExcerpt\":" << quote(o.evidence_excerpt) << ",\"uncertainty\":" << quote(o.uncertainty) << '}';
    }
    out << "]}\n"; return out.str();
}
}

int main(int argc,char ** argv) {
    try {
        require(argc>=5,"usage: source-developed-sections MANIFEST TOKENIZER BASE_MODEL NEW_OUTPUT_DIRECTORY [--preflight-only] --device cuda [--threads 1..64] [--attention eager|flash]");
        bool preflight_only=false;
        yue2::AutoregressiveOptions model_options; // No LoRA: base semantic model.
        model_options.threads=1;
        model_options.flash_attention=false; // Eager matches the accepted baseline.
        for (int i=5;i<argc;++i) {
            const std::string arg=argv[i];
            if (arg=="--preflight-only") preflight_only=true;
            else if (arg=="--device" && i+1<argc) model_options.device=argv[++i];
            else if (arg=="--threads" && i+1<argc) {
                const std::string n=argv[++i]; std::size_t consumed=0;
                model_options.threads=std::stoi(n,&consumed);
                require(consumed==n.size() && model_options.threads>0 && model_options.threads<=64,"thread count must be in [1,64]");
            } else if (arg=="--attention" && i+1<argc) {
                const std::string attention=argv[++i];
                require(attention=="eager" || attention=="flash","attention must be eager or flash");
                model_options.flash_attention=attention=="flash";
            } else throw std::runtime_error("unknown or incomplete command option: "+arg);
        }
        require(preflight_only || model_options.device=="cuda","semantic inference requires explicit --device cuda; no automatic/CPU fallback");
        auto request=read_manifest(argv[1]);
        require(sd::sha256_file(argv[2])==request.semantic_model.tokenizer_sha256,"text tokenizer hash mismatch");
        yue2::TextTokenizer tokenizer(argv[2]);
        auto budget=sd::preflight(request,tokenizer); // ALL future contexts before model loading.
        const fs::path out=argv[4];
        require(fs::create_directory(out),"output directory must be new and have an existing parent");
        write_bytes(out/"preflight.json",preflight_json(budget));
        if (preflight_only) { std::cout << "Preflight passed; no semantic model loaded or sampled.\n"; return 0; }
        std::cerr << "SEMANTIC_RUNTIME requested_device=cuda attention=" << (model_options.flash_attention ? "flash":"eager")
                  << " threads=" << model_options.threads << " lora=none immutable_model_directory_required=true\n";
        require(sd::sha256_file(argv[3])==request.semantic_model.checkpoint_sha256,"base semantic model hash mismatch");
        yue2::AutoregressiveModel model(argv[3],model_options);
        sd::Control control;
        control.on_progress=[](std::size_t s,std::uint32_t n,std::uint32_t total) {
            if (n==1 || n==total || n%100==0) std::cerr << "SEMANTIC_PROGRESS section=" << s << " sampled=" << n << " total=" << total << '\n';
        };
        control.on_prefill_progress=[](std::size_t s,std::size_t n,std::size_t total) {
            std::cerr << "SEMANTIC_PREFILL section=" << s << " consumed=" << n << " total=" << total << '\n';
        };
        std::size_t emitted=0;
        control.on_section=[&](const sd::SectionResult & s,const std::vector<std::int32_t> & cumulative) {
            std::ostringstream name; name << "section-" << std::setw(4) << std::setfill('0') << emitted++;
            const auto stem=name.str();
            write_ids(out/(stem+".positive-prefix.i32"),s.positive_prefix_ids);
            if (!s.negative_prefix_ids.empty()) write_ids(out/(stem+".negative-prefix.i32"),s.negative_prefix_ids);
            write_ids(out/(stem+".sampled-vocabulary.i32"),s.sampled_vocabulary_ids);
            write_ids(out/(stem+".new-only.i32"),s.new_raw_codec_ids);
            write_ids(out/(stem+".cumulative-new-only.i32"),cumulative);
            write_bytes(out/(stem+".receipt.json"),receipt_json(s.receipt));
        };
        const auto result=sd::generate_sections(request,tokenizer,model,control);
        write_ids(out/"new-only.i32",result.new_raw_codec_ids);
        std::ostringstream receipt;
        receipt << "{\"status\":\"semantic_generation_complete_not_acoustic_or_musical_qualification\",\"manifestSha256\":"
            << quote(sd::sha256_file(argv[1])) << ",\"newOnlyCodesSha256\":" << quote(sd::sha256_ids(result.new_raw_codec_ids))
            << ",\"newOnlyCodeCount\":" << result.new_raw_codec_ids.size() << ",\"sourceCodesInOutput\":0,\"sections\":" << emitted
            << ",\"requestedDevice\":\"cuda\",\"requestedAttention\":" << quote(model_options.flash_attention ? "flash":"eager")
            << ",\"requestedThreads\":" << model_options.threads << ",\"immutableModelDirectoryRequired\":true}\n";
        write_bytes(out/"receipt.json",receipt.str());
        std::cout << "New semantic codes saved; acoustic rendering and musical quality remain unqualified.\n";
        return 0;
    } catch (const std::exception & e) {
        std::cerr << "source-developed-sections: " << e.what() << '\n';
        return 1;
    }
}
