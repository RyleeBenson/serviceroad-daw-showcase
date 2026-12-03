// Experimental source-visible native file stages. Does not replace accepted runner.
// Host MUST verify pinned model/binary/input hashes and stage receipts before use.
#include "yue2/audio.h"
#include "yue2/autoregressive.h"
#include "yue2/mert2_encoder.h"
#include "yue2/tokenizer.h"
#include "yue2/vae.h"
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>
#include <fcntl.h>
#include <unistd.h>

namespace {
namespace fs=std::filesystem;
std::string text_file(const fs::path &p,std::size_t limit){
 std::ifstream in(p,std::ios::binary); if(!in)throw std::runtime_error("cannot read "+p.string());
 const auto size=fs::file_size(p);if(size>limit)throw std::runtime_error("text input exceeds declared bound");
 return std::string(std::istreambuf_iterator<char>(in),{});
}
std::uint64_t number(const std::string &text,std::uint64_t maximum){
 if(text.empty()||text.find_first_not_of("0123456789")!=std::string::npos)throw std::invalid_argument("expected unsigned integer");
 std::size_t used=0;auto value=std::stoull(text,&used);if(used!=text.size()||value>maximum)throw std::invalid_argument("integer outside bound");return value;
}
void write_exclusive(const fs::path&p,const std::vector<std::uint8_t>&bytes){
 const int fd=::open(p.c_str(),O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0600);
 if(fd<0)throw std::runtime_error("cannot create new output: "+p.string());
 std::size_t offset=0;
 while(offset<bytes.size()){
  const auto written=::write(fd,bytes.data()+offset,bytes.size()-offset);
  if(written<0&&errno==EINTR)continue;
  if(written<=0){::close(fd);throw std::runtime_error("output write failed");}
  offset+=static_cast<std::size_t>(written);
 }
 if(::close(fd)!=0)throw std::runtime_error("output close failed");
}
template<typename T>void write_words(const fs::path&p,const std::vector<T>&values){
 static_assert(sizeof(T)==4);std::vector<std::uint8_t>bytes;bytes.reserve(values.size()*4);
 for(const auto value:values){std::uint32_t word;std::memcpy(&word,&value,4);for(unsigned shift=0;shift<32;shift+=8)bytes.push_back(static_cast<std::uint8_t>(word>>shift));}
 write_exclusive(p,bytes);
}
template<typename T>std::vector<T>read_words(const fs::path&p,std::size_t max_words){
 static_assert(sizeof(T)==4);const auto bytes=fs::file_size(p);
 if(bytes==0||bytes%4||bytes>max_words*4)throw std::invalid_argument("raw array has invalid size");
 std::ifstream in(p,std::ios::binary);if(!in)throw std::runtime_error("cannot read raw array");
 std::vector<T>output;output.reserve(bytes/4);
 for(std::size_t i=0;i<bytes/4;++i){unsigned char b[4];if(!in.read(reinterpret_cast<char*>(b),4))throw std::runtime_error("truncated raw array");
  std::uint32_t word=std::uint32_t(b[0])|(std::uint32_t(b[1])<<8)|(std::uint32_t(b[2])<<16)|(std::uint32_t(b[3])<<24);T value;std::memcpy(&value,&word,4);output.push_back(value);}
 return output;
}
void codes_valid(const std::vector<std::int32_t>&codes){for(auto code:codes)if(code<0||code>=32768)throw std::invalid_argument("invalid raw codec ID");}
void floats_valid(const std::vector<float>&values){for(auto value:values)if(!std::isfinite(value))throw std::invalid_argument("nonfinite tensor input or output");}
}

int main(int argc,char**argv){
 try{
  // Positional files only. No shell interpolation or guessed JSON dependency.
  if(argc!=10)throw std::invalid_argument("usage: srd-new-audio-stages STAGE MODELS INPUT NEW_OUT_DIR THREADS SEED ODE_STEPS DEVICE ATTENTION");
  const std::string stage=argv[1],device=argv[8],attention=argv[9];
  const fs::path models=argv[2],input=argv[3],out=argv[4];
  const auto threads=number(argv[5],64),seed=number(argv[6],std::numeric_limits<std::uint32_t>::max()),steps=number(argv[7],64);
  if(threads<1||steps<1||(device!="cpu"&&device!="cuda")||(attention!="eager"&&attention!="flash"))throw std::invalid_argument("invalid runtime parameters");
  if(stage!="tokenize"&&stage!="flow_generated"&&stage!="decode")throw std::invalid_argument("unsupported stage");
  if(!fs::create_directory(out))throw std::invalid_argument("output directory must be new and separate");
  if(stage=="tokenize"){
   if(device!="cpu")throw std::invalid_argument("accepted encoder route requires explicit cpu");
   auto audio=yue2::audio::read_wav_mono(input);
   if(audio.sample_rate!=48000||audio.samples.size()<48000)throw std::invalid_argument("full canonical input must be48k and at least1s");
   const auto canonical_count=audio.samples.size();
   auto mono=yue2::audio::resample_sinc(audio.samples,48000,24000);
   if(mono.size()!=canonical_count/2)throw std::runtime_error("resampler count differs from pinned source law");
   floats_valid(mono);write_words(out/"tokenizer-input-mono24.f32",mono);
   std::cout<<"SOURCE_CONVERSION canonical_frames="<<canonical_count<<" mono24_samples="<<mono.size()<<" count_remainder_48k="<<canonical_count%2<<" original_pcm_lossless=false\n";
   yue2::mert2::EncoderOptions options;options.device="cpu";options.threads=static_cast<int>(threads);
   yue2::mert2::Encoder encoder((models/"yue2-semantic-tokenizer-0.7B-v1.0-F16.gguf").string(),options);
   auto codes=encoder.semantic_tokens_24k(mono);codes_valid(codes);
   if(codes.size()!=(mono.size()*25+12000)/24000)throw std::runtime_error("semantic count differs from complete source law");
   write_words(out/"semantic.i32",codes);
   std::cout<<"TOKENIZE_RESULT source_codes="<<codes.size()<<" mono24_samples="<<mono.size()<<"\n";
  }else if(stage=="flow_generated"){
   if(device!="cuda")throw std::invalid_argument("generated-code acoustic stage requires cuda; no fallback");
   auto codes=read_words<std::int32_t>(input,24576);codes_valid(codes);
   // Request text is separately supplied beside the NEW semantic-code artifact.
   yue2::SongRequest request;request.symbolic_mode=yue2::SymbolicMode::off;
   request.style=text_file(input.parent_path()/"style.txt",4096);request.lyrics=text_file(input.parent_path()/"lyrics.txt",16384);
   if(request.style.find_first_not_of(" \r\n\t")==std::string::npos)throw std::invalid_argument("style must be nonempty");
   yue2::TextTokenizer tokenizer((models/"yue2-qwen.tiktoken").string());
   const auto prefix=yue2::make_positive_prefix(request,tokenizer);
   yue2::AutoregressiveOptions options;options.device=device;options.threads=static_cast<int>(threads);options.flash_attention=attention=="flash";
   // NO realaudio-v9 LoRA: this stage is ordinary newly sampled semantic codes.
   // Fixed source-code reconstruction is a different adapter/qualification.
   yue2::AutoregressiveModel model((models/"yue2-3.6B-v1.0-Q8_0.gguf").string(),options);
   yue2::FlowOptions flow;flow.ode_steps=static_cast<std::uint32_t>(steps);
   auto latents=model.synthesize_latents(prefix,codes,seed,flow);
   if(latents.size()!=codes.size()*64)throw std::runtime_error("unexpected latent shape");
   floats_valid(latents);write_words(out/"positive-prefix.i32",prefix);write_words(out/"latent.f32",latents);
   std::cout<<"FLOW_RESULT requested_code_role=new_semantic_only host_lineage_verification=required lora=none prefix_tokens="<<prefix.size()<<" new_codes="<<codes.size()<<" latent_frames="<<latents.size()/64<<"\n";
  }else{
   if(device!="cuda")throw std::invalid_argument("decode requires cuda; no fallback");
   auto latents=read_words<float>(input,24576*64);floats_valid(latents);
   if(latents.size()%64)throw std::invalid_argument("latent array must contain whole64D frames");
   yue2::VaeRuntimeOptions options;options.device=device;options.threads=static_cast<int>(threads);
   yue2::VaeDecoder decoder((models/"yue2-vae-v1.0-F16.gguf").string(),options);
   auto audio=decoder.decode(latents);floats_valid(audio.interleaved_samples);
   const auto expected=1920*(latents.size()/64)-64;
   if(audio.sample_rate!=48000||audio.channels!=2||audio.interleaved_samples.size()!=2*expected)throw std::runtime_error("decoded output violates exact frame law");
   auto wav=yue2::audio::encode_wav_float(audio.interleaved_samples,48000,2);write_exclusive(out/"new-recording.wav",wav);
   std::cout<<"DECODE_RESULT new_frames="<<expected<<" source_prefix_exclusion=requires_bound_semantic_receipt stereo=true sample_rate=48000\n";
  }
  return 0;
 }catch(const std::exception&error){std::cerr<<"srd-new-audio-stages: "<<error.what()<<'\n';return 2;}
}
