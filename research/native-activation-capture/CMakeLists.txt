cmake_minimum_required(VERSION 3.20)
project(endo_native_capture LANGUAGES C CXX)

set(LLAMA_SOURCE "" CACHE PATH "Clean local llama.cpp-endophasia checkout")
set(LLAMA_PIN "fa9f928f25a5fc765c7d0d1c7deb64e8f1a762a4")
if(NOT CMAKE_SYSTEM_NAME STREQUAL "Linux" OR NOT CMAKE_BUILD_TYPE STREQUAL "Release"
   OR NOT EXISTS "${LLAMA_SOURCE}/include/llama.h")
    message(FATAL_ERROR "Use a Linux Release build and set LLAMA_SOURCE to the pinned fork")
endif()
find_package(Git REQUIRED)
include(verify-engine.cmake)
add_custom_target(endo-verify-engine COMMAND "${CMAKE_COMMAND}"
    "-DLLAMA_SOURCE=${LLAMA_SOURCE}" "-DLLAMA_PIN=${LLAMA_PIN}" "-DGIT_EXECUTABLE=${GIT_EXECUTABLE}"
    -P "${CMAKE_CURRENT_SOURCE_DIR}/verify-engine.cmake" VERBATIM)

set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
foreach(opt GGML_BACKEND_DL GGML_CANN GGML_RPC GGML_VULKAN GGML_SYCL GGML_OPENCL GGML_HIP GGML_MUSA
        GGML_WEBGPU GGML_ZDNN GGML_VIRTGPU GGML_OPENVINO GGML_ET GGML_ZENDNN GGML_BLAS GGML_OPENMP GGML_KOMPUTE GGML_METAL
        GGML_NATIVE GGML_CPU_ALL_VARIANTS LLAMA_BUILD_COMMON LLAMA_BUILD_TESTS LLAMA_BUILD_TOOLS
        LLAMA_BUILD_EXAMPLES LLAMA_BUILD_SERVER LLAMA_BUILD_APP)
    set(${opt} OFF CACHE BOOL "" FORCE)
endforeach()
add_subdirectory("${LLAMA_SOURCE}" "${CMAKE_BINARY_DIR}/llama" EXCLUDE_FROM_ALL)

set(build_info "${CMAKE_SYSTEM_NAME}/${CMAKE_SYSTEM_PROCESSOR}; ${CMAKE_CXX_COMPILER_ID} ${CMAKE_CXX_COMPILER_VERSION}; ${CMAKE_BUILD_TYPE}")
foreach(opt CMAKE_C_FLAGS CMAKE_CXX_FLAGS CMAKE_C_FLAGS_RELEASE CMAKE_CXX_FLAGS_RELEASE CMAKE_CUDA_ARCHITECTURES
        CMAKE_CUDA_COMPILER_VERSION CMAKE_CUDA_FLAGS CMAKE_CUDA_FLAGS_RELEASE GGML_CUDA GGML_CUDA_GRAPHS
        GGML_NATIVE GGML_OPENMP GGML_CPU_REPACK GGML_AVX GGML_AVX2 GGML_AVX512 GGML_FMA GGML_F16C GGML_LLAMAFILE)
    string(APPEND build_info "; ${opt}=${${opt}}")
endforeach()
configure_file(build.h.in build.h @ONLY)
add_executable(endo-native-capture native.cpp)
target_compile_features(endo-native-capture PRIVATE cxx_std_17)
target_include_directories(endo-native-capture PRIVATE "${CMAKE_BINARY_DIR}" "${LLAMA_SOURCE}/vendor" "${LLAMA_SOURCE}/src")
target_link_libraries(endo-native-capture PRIVATE llama)
add_dependencies(llama endo-verify-engine)
option(ENDO_CAPTURE_SANITIZE "Sanitize the acquisition wrapper for its self-test" OFF)
if(ENDO_CAPTURE_SANITIZE)
    target_compile_options(endo-native-capture PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer)
    target_link_options(endo-native-capture PRIVATE -fsanitize=address,undefined)
endif()
enable_testing()
add_test(NAME no_opt_in COMMAND endo-native-capture)
set_tests_properties(no_opt_in PROPERTIES WILL_FAIL TRUE)
add_test(NAME callback_contract COMMAND endo-native-capture --self-test)
