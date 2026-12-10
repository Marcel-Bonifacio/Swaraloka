# Build for x86-64 CPUs without AVX (SSE4.2 baseline, matching RUSTFLAGS
# target-cpu=x86-64-v2): older Pentium, Celeron and pre-2013 Core processors.
# whisper-rs-sys and llama-cpp-sys-2 forward CMAKE_* variables, so this runs
# after project() and before ggml defines its options.
include("${CMAKE_CURRENT_LIST_DIR}/force-portable-ggml.cmake")
foreach(feature GGML_AVX GGML_AVX2 GGML_AVX_VNNI GGML_FMA GGML_F16C GGML_BMI2)
  set(${feature} OFF CACHE BOOL "Not available on older CPUs" FORCE)
endforeach()
