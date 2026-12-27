// spellsource_luau.h — Embedded sandboxed Luau VM & 50 PPU pixel-art runtime C ABI
#pragma once

#include <stddef.h>
#include <stdint.h>

#if defined(_WIN32)
#  if defined(SS_LUAU_BUILD_SHARED)
#    define SS_LUAU_API __declspec(dllexport)
#  else
#    define SS_LUAU_API
#  endif
#elif defined(__GNUC__) || defined(__clang__)
#  define SS_LUAU_API __attribute__((visibility("default")))
#else
#  define SS_LUAU_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

#define SS_LUAU_ABI_VERSION 1u

typedef struct SsLuauVm SsLuauVm;

typedef enum SsLuauStatus {
    SS_LUAU_OK               = 0,
    SS_LUAU_ERR_INVALID_ARG  = 1,
    SS_LUAU_ERR_COMPILE      = 2,
    SS_LUAU_ERR_LOAD         = 3,
    SS_LUAU_ERR_RUNTIME      = 4,
    SS_LUAU_ERR_INSN_LIMIT   = 5,
    SS_LUAU_ERR_PIXEL_LIMIT  = 6,
    SS_LUAU_ERR_MEMORY_LIMIT = 7,
    SS_LUAU_ERR_UNSUPPORTED  = 8
} SsLuauStatus;

// Returns SS_LUAU_ABI_VERSION (1).
SS_LUAU_API uint32_t ss_luau_abi_version(void);

// Creates a sandboxed Luau VM instance enforcing max_heap_bytes (0 => default 2 MiB).
// Returns NULL on allocation failure.
SS_LUAU_API SsLuauVm* ss_luau_vm_create(size_t max_heap_bytes);

// Destroys a VM created by ss_luau_vm_create. Safe to pass NULL.
SS_LUAU_API void ss_luau_vm_destroy(SsLuauVm* vm);

// Compiles Luau source text into portable Luau bytecode (available when built with
// SS_LUAU_ENABLE_COMPILER; otherwise returns SS_LUAU_ERR_UNSUPPORTED).
// On SS_LUAU_OK, *out_bytecode is heap-allocated and must be freed via ss_luau_free_buffer().
SS_LUAU_API int32_t ss_luau_compile(
    const char* source,
    size_t len,
    uint8_t** out_bytecode,
    size_t* out_len,
    char* err_buf,
    size_t err_cap);

// Frees a buffer allocated by ss_luau_compile. Safe to pass NULL.
SS_LUAU_API void ss_luau_free_buffer(void* ptr);

// Executes a compiled status-effect Luau program in a fresh sandboxed thread against
// integer-grid pixel masks and outputs straight RGBA8 buffers (each width * height * 4 bytes,
// or NULL to ignore that layer).
// Enforces max_vm_insns, max_pixel_ops, VM heap limit, and strictly blocks opaque writes
// (alpha >= 224) over protected_mask cells.
// On any error or budget violation, output buffers are cleared and a non-zero SsLuauStatus is returned.
SS_LUAU_API int32_t ss_luau_run_status_program(
    SsLuauVm* vm,
    const uint8_t* bytecode,
    size_t bytecode_len,
    int32_t width,
    int32_t height,
    const uint8_t* ink_mask,
    const uint8_t* protected_mask,
    int32_t tick,
    uint32_t seed,
    uint8_t* out_back_rgba,
    uint8_t* out_front_rgba,
    uint8_t* out_contour_rgba,
    uint32_t max_vm_insns,
    uint32_t max_pixel_ops,
    char* err_buf,
    size_t err_cap);

#ifdef __cplusplus
}
#endif
