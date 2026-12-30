cmake_minimum_required(VERSION 3.16)
project(spellsource_luau LANGUAGES CXX C)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(SS_LUAU_BUILD_SHARED "Build libspellsource_luau as a shared library (.so/.dylib/.dll)" ON)
option(SS_LUAU_ENABLE_COMPILER "Enable ss_luau_compile (links Luau.Compiler + Luau.Ast)" ON)
option(SS_LUAU_BUILD_TESTS "Build native C++ unit tests" ON)
option(SS_LUAU_USE_LONGJMP "Use longjmp instead of C++ exceptions in Luau VM" OFF)

# Ensure upstream Luau never builds CLI tools, tests, or CodeGen JIT
set(LUAU_BUILD_CLI OFF CACHE BOOL "" FORCE)
set(LUAU_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LUAU_BUILD_WEB OFF CACHE BOOL "" FORCE)
set(LUAU_BUILD_SHARED OFF CACHE BOOL "" FORCE)
set(LUAU_WERROR OFF CACHE BOOL "" FORCE)

set(SS_LUAU_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/luau")
if(NOT EXISTS "${SS_LUAU_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "Luau source not found at ${SS_LUAU_DIR}. Run scripts/build.sh or clone https://github.com/luau-lang/luau.git --depth 1 into third_party/luau.")
endif()

# Position-independent code for shared library builds
if(SS_LUAU_BUILD_SHARED)
    set(CMAKE_POSITION_INDEPENDENT_CODE ON)
endif()

add_subdirectory("${SS_LUAU_DIR}" "${CMAKE_CURRENT_BINARY_DIR}/luau" EXCLUDE_FROM_ALL)

if(SS_LUAU_USE_LONGJMP)
    target_compile_definitions(Luau.VM PUBLIC LUA_USE_LONGJMP=1)
endif()

if(SS_LUAU_BUILD_SHARED)
    add_library(spellsource_luau SHARED src/spellsource_luau.cpp)
    target_compile_definitions(spellsource_luau PRIVATE SS_LUAU_BUILD_SHARED=1)
else()
    add_library(spellsource_luau STATIC src/spellsource_luau.cpp)
endif()

target_include_directories(spellsource_luau PUBLIC
    "${CMAKE_CURRENT_SOURCE_DIR}/include"
)

# Link Luau.VM ONLY (NEVER Luau.CodeGen!)
target_link_libraries(spellsource_luau PRIVATE Luau.VM)

if(SS_LUAU_ENABLE_COMPILER)
    target_compile_definitions(spellsource_luau PRIVATE SS_LUAU_ENABLE_COMPILER=1)
    target_link_libraries(spellsource_luau PRIVATE Luau.Compiler Luau.Ast)
endif()

if(NOT MSVC)
    target_compile_options(spellsource_luau PRIVATE
        -fvisibility=hidden
        -Wall
        -Wextra
        -Wno-unused-parameter
    )
endif()

if(UNIX AND NOT APPLE AND NOT EMSCRIPTEN AND SS_LUAU_BUILD_SHARED)
    target_link_options(spellsource_luau PRIVATE -static-libstdc++ -static-libgcc -Wl,--exclude-libs,ALL)
endif()

if(SS_LUAU_BUILD_TESTS AND NOT EMSCRIPTEN AND NOT IOS)
    enable_testing()
    add_executable(test_luau_vm tests/test_luau_vm.cpp)
    target_link_libraries(test_luau_vm PRIVATE spellsource_luau)
    add_test(NAME test_luau_vm COMMAND test_luau_vm)

    if(SS_LUAU_ENABLE_COMPILER)
        add_executable(ss_luau_cli src/ss_luau_cli.cpp src/spellsource_luau.cpp)
        target_include_directories(ss_luau_cli PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/include")
        target_compile_definitions(ss_luau_cli PRIVATE SS_LUAU_ENABLE_COMPILER=1 SS_LUAU_CLI=1)
        target_link_libraries(ss_luau_cli PRIVATE Luau.VM Luau.Compiler Luau.Ast)
    endif()
endif()
