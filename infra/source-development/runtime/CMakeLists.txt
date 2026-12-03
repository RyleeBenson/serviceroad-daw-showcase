# Include after the exact pinned and patched existing YuE2 source tree.
if(NOT TARGET yue2)
  message(FATAL_ERROR "A verified pinned yue2 target is required; no network fetch or substitute is permitted")
endif()
add_executable(srd-new-audio-stages new_audio_stages.cpp)
target_compile_features(srd-new-audio-stages PRIVATE cxx_std_17)
target_link_libraries(srd-new-audio-stages PRIVATE yue2)
