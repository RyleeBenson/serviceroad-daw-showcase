#include "source_developed_sections.h"
#include "stub_model.h"
#include "yue2/tokenizer.h"
#include <cassert>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>

namespace sd=service_road::source_developed;
unsigned checks=0;
void check(bool condition) { ++checks; if (!condition) throw std::runtime_error("test assertion failed " + std::to_string(checks)); }
template<class Fn> void rejects(Fn fn) {
    bool rejected=false;
    try { fn(); } catch (const std::exception &) { rejected=true; }
    check(rejected);
}

sd::Request fixture() {
    sd::Request r;
    r.overall_style="Synthetic test instrumental metal; not an artist brief.";
    const std::string h(64,'a');
    r.primary.source={"synthetic-primary",h,48000,12637ULL*1920};
    r.primary.encoder_pcm_sha256=h;
    r.primary.encoder_coverage_receipt_sha256=h;
    r.primary.encoder_frames_24khz=12637ULL*960;
    r.primary.covered_end_frame=r.primary.encoder_frames_24khz;
    for (int i=0; i<12637; ++i) r.primary.raw_codec_ids.push_back(i%32768);
    r.reference.source={"synthetic-reference",std::string(64,'b'),44100,44100*9};
    r.reference.evidence_receipt_sha256=h;
    r.reference.observations={
        {"a",0,44100*3,"Synthetic sparse opening.","No beat or meter established."},
        {"b",44100*3,44100*6,"Synthetic increase in activity.","No precise onset map established."},
        {"c",44100*6,44100*9,"Synthetic release.","No pulse rate established."}};
    r.sections={
        {"opening",{"a"},"Sparse opening; pulse remains unspecified.",10,60},
        {"build",{"b"},"Increase relative intensity without assigning BPM.",10,80},
        {"release",{"c"},"Release relative intensity; let the ending settle.",10,40}};
    r.semantic_model={h,h,std::string(40,'c'),{}};
    r.seed=12345;
    return r;
}

int main() {
    yue2::TextTokenizer tokenizer;
    yue2::AutoregressiveModel model("TEST_DOUBLE_NO_WEIGHTS");
    check(sd::sha256_bytes("")=="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    check(sd::sha256_bytes("abc")=="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    check(sd::sha256_bytes(std::string(1000000,'a'))=="cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
    auto request=fixture();
    auto original=request.primary.raw_codec_ids;
    auto pf=sd::preflight(request,tokenizer);
    check(test_stub::calls.empty());
    check(pf.total_new_frames_upper_bound==180);
    check(pf.total_source_tokens_refed==2*3*12637);
    check(pf.total_sample_steps_upper_bound==180 && pf.total_branch_sample_steps_upper_bound==360);
    std::size_t callbacks=0;
    sd::Control control;
    control.on_section=[&](const auto & section,const auto & all) {
        ++callbacks;
        check(section.receipt.cumulative_generated_codec_frames==all.size());
    };
    auto a=sd::generate_sections(request,tokenizer,model,control);
    check(a.new_raw_codec_ids.size()==180 && callbacks==3 && a.sections.size()==3);
    check(request.primary.raw_codec_ids==original && test_stub::calls.size()==3);
    std::size_t previous=0;
    for (std::size_t i=0;i<a.sections.size();++i) {
        const auto & s=a.sections[i];
        const auto & c=test_stub::calls[i];
        const auto & r=s.receipt;
        check(r.full_source_tokens==12637 && r.prior_new_tokens==previous);
        check(c.positive==s.positive_prefix_ids && c.negative==s.negative_prefix_ids);
        for (const auto * ids : {&c.positive,&c.negative}) {
            const auto base=ids==&c.positive ? r.positive_text_prefix_tokens:r.negative_text_prefix_tokens;
            check((*ids)[base-1]==yue2::kMusicStartToken);
            for (std::size_t j=0;j<12637;++j) check((*ids)[base+j]==yue2::kCodecOffset+original[j]);
            for (std::size_t j=0;j<previous;++j) check((*ids)[base+12637+j]==yue2::kCodecOffset+a.new_raw_codec_ids[j]);
        }
        check(s.positive_prefix_ids.front()==yue2::kEodToken);
        check(s.positive_prefix_ids[r.positive_text_prefix_tokens-3]==yue2::kAbcStartToken);
        check(s.positive_prefix_ids[r.positive_text_prefix_tokens-2]==yue2::kAbcEndToken);
        check(r.positive_prefix_ids_sha256==sd::sha256_ids(s.positive_prefix_ids));
        check(r.new_raw_codes_sha256==sd::sha256_ids(s.new_raw_codec_ids));
        check(r.native_style_sha256==sd::sha256_bytes(request.sections[i].native_style));
        check(r.reference_observations.size()==1);
        check(r.codec_budget_boundary && !r.reached_music_end);
        for (std::size_t j=0;j<s.new_raw_codec_ids.size();++j) {
            check(s.sampled_vocabulary_ids[j]==s.new_raw_codec_ids[j]+yue2::kCodecOffset);
            check(a.new_raw_codec_ids[previous+j]==s.new_raw_codec_ids[j]);
        }
        previous+=s.new_raw_codec_ids.size();
    }
    auto b=sd::generate_sections(request,tokenizer,model);
    check(a.new_raw_codec_ids==b.new_raw_codec_ids);
    for (std::size_t i=0;i<a.sections.size();++i) check(a.sections[i].receipt.positive_prefix_ids_sha256==b.sections[i].receipt.positive_prefix_ids_sha256);
    auto changed=request;
    changed.sections[0].native_style="Different synthetic opening control.";
    check(sd::generate_sections(changed,tokenizer,model).new_raw_codec_ids!=a.new_raw_codec_ids);
    changed=request; changed.primary.raw_codec_ids[0]=123;
    check(sd::generate_sections(changed,tokenizer,model).new_raw_codec_ids!=a.new_raw_codec_ids);

    test_stub::reset();
    auto invalid=request; invalid.sections.back().max_new_frames=24000;
    rejects([&]{ sd::generate_sections(invalid,tokenizer,model); });
    check(test_stub::calls.empty()); // Future overflow caught BEFORE first inference.
    invalid=request; invalid.primary.raw_codec_ids[0]=yue2::kCodecOffset;
    rejects([&]{sd::preflight(invalid,tokenizer);});
    invalid=request; invalid.primary.raw_codec_ids.pop_back();
    rejects([&]{sd::preflight(invalid,tokenizer);});
    invalid=request; --invalid.primary.covered_end_frame;
    rejects([&]{sd::preflight(invalid,tokenizer);});
    invalid=request; --invalid.reference.observations.back().end_frame;
    rejects([&]{sd::preflight(invalid,tokenizer);});
    invalid=request; ++invalid.reference.observations[1].begin_frame;
    rejects([&]{sd::preflight(invalid,tokenizer);});
    invalid=request; invalid.reference.observations[1].uncertainty="";
    rejects([&]{sd::preflight(invalid,tokenizer);});
    invalid=request; invalid.sections.back().observation_ids={"a"};
    rejects([&]{sd::preflight(invalid,tokenizer);});
    invalid=request; invalid.sections.back().id=invalid.sections.front().id;
    rejects([&]{sd::preflight(invalid,tokenizer);});
    invalid=request; invalid.semantic_model.lora_sha256={std::string(64,'d')};
    rejects([&]{sd::preflight(invalid,tokenizer);});
    invalid=request; invalid.seed=std::numeric_limits<std::uint64_t>::max();
    rejects([&]{sd::preflight(invalid,tokenizer);});
    tokenizer.inject_special=true;
    rejects([&]{sd::preflight(request,tokenizer);});
    tokenizer.inject_special=false;

    auto exact=request;
    exact.sections.resize(1);
    exact.sections[0].observation_ids={"a","b","c"};
    auto e=sd::preflight(exact,tokenizer);
    exact.sections[0].max_new_frames=24576-e.sections[0].positive_text_prefix_tokens-12637;
    check(sd::preflight(exact,tokenizer).sections[0].positive_context_tokens_upper_bound==24576);
    ++exact.sections[0].max_new_frames;
    rejects([&]{sd::preflight(exact,tokenizer);});
    tokenizer.negative_padding=12000;
    rejects([&]{sd::preflight(request,tokenizer);});
    tokenizer.negative_padding=0;

    auto no_cfg=request; no_cfg.guidance_scale=1;
    test_stub::reset();
    auto direct=sd::generate_sections(no_cfg,tokenizer,model);
    check(!direct.preflight.classifier_free_guidance && direct.preflight.total_source_tokens_refed==3*12637);
    check(test_stub::calls[0].negative.empty());
    test_stub::reset(); test_stub::natural_final=true;
    auto natural=sd::generate_sections(request,tokenizer,model);
    check(natural.new_raw_codec_ids.size()==150 && natural.sections.back().receipt.reached_music_end);
    test_stub::reset(); test_stub::bad_token=true;
    rejects([&]{sd::generate_sections(request,tokenizer,model);});
    test_stub::reset(); test_stub::short_result=true;
    rejects([&]{sd::generate_sections(request,tokenizer,model);});
    test_stub::reset(); test_stub::premature_end=true;
    rejects([&]{sd::generate_sections(request,tokenizer,model);});
    test_stub::reset();
    bool cancelled=false;
    sd::Control cancel_control;
    cancel_control.should_cancel=[&]{return cancelled;};
    cancel_control.on_section=[&](const auto &,const auto &){cancelled=true;};
    rejects([&]{sd::generate_sections(request,tokenizer,model,cancel_control);});
    check(test_stub::calls.size()==1);
    auto bounded=request; bounded.prefill_chunk_tokens=1024;
#ifdef SERVICEROAD_YUE2_BOUNDED_PREFILL
    test_stub::reset();
    std::size_t prefills=0;
    sd::Control bound_control;
    bound_control.on_prefill_progress=[&](std::size_t,std::size_t n,std::size_t total){check(n==total);++prefills;};
    auto bound=sd::generate_sections(bounded,tokenizer,model,bound_control);
    check(prefills==3 && test_stub::calls[0].prefill_chunk==1024 && bound.sections[0].receipt.prefill_chunk_tokens==1024);
    check(bound.sections[0].receipt.prefill_progress_trace.size()==1);
#else
    rejects([&]{sd::preflight(bounded,tokenizer);});
#endif
    std::cout << "PASS " << checks << " focused assertions; synthetic stub model/tokenizer, no neural inference\n";
    std::cout << "IDS_SHA256 " << sd::sha256_ids({0,1,32767,151853,184620,-1}) << "\n";
}
