#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${ROOT_DIR}/../.." && pwd)"
LUAU_DIR="${ROOT_DIR}/third_party/luau"
UNITY_PLUGINS="${REPO_ROOT}/spellsource-client/src/unity/Assets/Plugins"

UNITY_EMSCRIPTEN_ROOT="${UNITY_EMSCRIPTEN_ROOT:-/home/administrator/Unity/Hub/Editor/6000.6.3f1/Editor/Data/PlaybackEngines/WebGLSupport/BuildTools/Emscripten}"
EMCMAKE="${UNITY_EMSCRIPTEN_ROOT}/emscripten/emcmake"
EMAR="${UNITY_EMSCRIPTEN_ROOT}/emscripten/emar"

ensure_luau() {
    if [[ ! -f "${LUAU_DIR}/CMakeLists.txt" ]]; then
        echo "[spellsource-luau] Cloning Luau (shallow) into ${LUAU_DIR}..."
        mkdir -p "$(dirname "${LUAU_DIR}")"
        git clone --depth 1 https://github.com/luau-lang/luau.git "${LUAU_DIR}"
    fi
}

build_linux() {
    echo "[spellsource-luau] Building Linux x86_64 shared library + unit tests..."
    local bdir="${ROOT_DIR}/build/linux-x86_64"
    mkdir -p "${bdir}"
    cmake -S "${ROOT_DIR}" -B "${bdir}" -G Ninja \
        -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_CXX_FLAGS="-std=c++17 -O3 -fPIC -fvisibility=hidden" \
        -DCMAKE_C_FLAGS="-O3 -fPIC -fvisibility=hidden" \
        -DSS_LUAU_BUILD_SHARED=ON \
        -DSS_LUAU_ENABLE_COMPILER=ON \
        -DSS_LUAU_BUILD_TESTS=ON \
        -DSS_LUAU_USE_LONGJMP=OFF
    cmake --build "${bdir}" --target spellsource_luau test_luau_vm ss_luau_cli

    mkdir -p "${UNITY_PLUGINS}/x86_64"
    cp -f "${bdir}/libspellsource_luau.so" "${UNITY_PLUGINS}/x86_64/libspellsource_luau.so"
    echo "[spellsource-luau] Installed: ${UNITY_PLUGINS}/x86_64/libspellsource_luau.so ($(stat -c%s "${UNITY_PLUGINS}/x86_64/libspellsource_luau.so") bytes)"

    echo "[spellsource-luau] Running native unit tests (test_luau_vm)..."
    "${bdir}/test_luau_vm"
}

build_webgl() {
    echo "[spellsource-luau] Building WebGL WASM static archive..."
    if [[ ! -x "${EMCMAKE}" ]]; then
        echo "ERROR: Unity Emscripten emcmake not found at ${EMCMAKE}" >&2
        exit 1
    fi

    local bdir="${ROOT_DIR}/build/webgl-wasm"
    mkdir -p "${bdir}"
    local em_flags="-std=c++17 -O3 -fno-rtti -DLUA_USE_LONGJMP=1 -fvisibility=hidden"

    # Set EM_CONFIG to Unity's bundled .emscripten config
    export EM_CONFIG="${UNITY_EMSCRIPTEN_ROOT}/.emscripten"
    export PATH="${UNITY_EMSCRIPTEN_ROOT}/emscripten:${UNITY_EMSCRIPTEN_ROOT}/llvm:${UNITY_EMSCRIPTEN_ROOT}/binaryen/bin:${UNITY_EMSCRIPTEN_ROOT}/node/bin:${PATH}"

    "${EMCMAKE}" cmake -S "${ROOT_DIR}" -B "${bdir}" -G Ninja \
        -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_CXX_FLAGS="${em_flags}" \
        -DCMAKE_C_FLAGS="-O3 -DLUA_USE_LONGJMP=1 -fvisibility=hidden" \
        -DSS_LUAU_BUILD_SHARED=OFF \
        -DSS_LUAU_ENABLE_COMPILER=OFF \
        -DSS_LUAU_BUILD_TESTS=OFF \
        -DSS_LUAU_USE_LONGJMP=ON
    cmake --build "${bdir}" --target spellsource_luau

    # Combine libspellsource_luau.a + libLuau.VM.a + libLuau.Common.a into a single self-contained static archive for Unity WebGL
    local merged="${bdir}/libspellsource_luau_merged.a"
    local tmpdir="${bdir}/merge_objs"
    rm -rf "${tmpdir}" "${merged}"
    mkdir -p "${tmpdir}/ss" "${tmpdir}/vm" "${tmpdir}/common"
    (cd "${tmpdir}/ss" && "${EMAR}" x "${bdir}/libspellsource_luau.a")
    (cd "${tmpdir}/vm" && "${EMAR}" x "${bdir}/luau/libLuau.VM.a")
    (cd "${tmpdir}/common" && "${EMAR}" x "${bdir}/luau/libLuau.Common.a")
    "${EMAR}" rcs "${merged}" "${tmpdir}/ss/"*.o "${tmpdir}/vm/"*.o "${tmpdir}/common/"*.o

    mkdir -p "${UNITY_PLUGINS}/WebGL"
    cp -f "${merged}" "${UNITY_PLUGINS}/WebGL/libspellsource_luau.a"
    echo "[spellsource-luau] Installed: ${UNITY_PLUGINS}/WebGL/libspellsource_luau.a ($(stat -c%s "${UNITY_PLUGINS}/WebGL/libspellsource_luau.a") bytes)"
}

build_ios() {
    if [[ "$(uname -s)" != "Darwin" ]]; then
        echo "ERROR: iOS arm64 static library build requires macOS with Xcode toolchain." >&2
        exit 1
    fi
    echo "[spellsource-luau] Building iOS arm64 static library (Luau.VM only, zero JIT)..."
    local bdir="${ROOT_DIR}/build/ios-arm64"
    mkdir -p "${bdir}"
    local ios_sdk
    ios_sdk="$(xcrun --sdk iphoneos --show-sdk-path)"
    cmake -S "${ROOT_DIR}" -B "${bdir}" -G Ninja \
        -DCMAKE_SYSTEM_NAME=iOS \
        -DCMAKE_OSX_ARCHITECTURES=arm64 \
        -DCMAKE_OSX_SYSROOT="${ios_sdk}" \
        -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0 \
        -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_CXX_FLAGS="-std=c++17 -O3 -fno-rtti -fvisibility=hidden" \
        -DCMAKE_C_FLAGS="-O3 -fvisibility=hidden" \
        -DSS_LUAU_BUILD_SHARED=OFF \
        -DSS_LUAU_ENABLE_COMPILER=OFF \
        -DSS_LUAU_BUILD_TESTS=OFF \
        -DSS_LUAU_USE_LONGJMP=OFF
    cmake --build "${bdir}" --target spellsource_luau

    local merged="${bdir}/libspellsource_luau_merged.a"
    libtool -static -o "${merged}" \
        "${bdir}/libspellsource_luau.a" \
        "${bdir}/luau/libLuau.VM.a" \
        "${bdir}/luau/libLuau.Common.a"

    mkdir -p "${UNITY_PLUGINS}/iOS"
    cp -f "${merged}" "${UNITY_PLUGINS}/iOS/libspellsource_luau.a"
    echo "[spellsource-luau] Installed: ${UNITY_PLUGINS}/iOS/libspellsource_luau.a"
}

build_cli() {
    echo "[spellsource-luau] Building standalone ss_luau_cli..."
    local bdir="${ROOT_DIR}/build/linux-x86_64"
    mkdir -p "${bdir}"
    cmake -S "${ROOT_DIR}" -B "${bdir}" -G Ninja \
        -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_CXX_FLAGS="-std=c++17 -O3 -fPIC -fvisibility=hidden" \
        -DCMAKE_C_FLAGS="-O3 -fPIC -fvisibility=hidden" \
        -DSS_LUAU_BUILD_SHARED=OFF \
        -DSS_LUAU_ENABLE_COMPILER=ON \
        -DSS_LUAU_BUILD_TESTS=ON \
        -DSS_LUAU_USE_LONGJMP=OFF
    cmake --build "${bdir}" --target ss_luau_cli
}

ensure_luau

TARGET="${1:-all}"
case "${TARGET}" in
    cli)
        build_cli
        ;;
    linux)
        build_linux
        ;;
    webgl)
        build_webgl
        ;;
    ios)
        build_ios
        ;;
    all)
        build_linux
        build_webgl
        ;;
    *)
        echo "Usage: $0 [all|linux|webgl|ios]" >&2
        exit 1
        ;;
esac
