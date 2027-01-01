// SPDX-License-Identifier: MIT
#include "Texel.h"

// Each WebAssembly instance owns a synth and fixed transfer buffers.
// The freestanding target has no libc or calls into the audio thread's host.
extern "C" {
void* memcpy(void* dst, const void* src, __SIZE_TYPE__ n) {
    auto* d = static_cast<unsigned char*>(dst);
    auto* s = static_cast<const unsigned char*>(src);
    for (__SIZE_TYPE__ i = 0; i < n; i++) d[i] = s[i];
    return dst;
}
void* memset(void* dst, int value, __SIZE_TYPE__ n) {
    auto* d = static_cast<unsigned char*>(dst);
    for (__SIZE_TYPE__ i = 0; i < n; i++) d[i] = static_cast<unsigned char>(value);
    return dst;
}

// A freestanding module must not run a dynamic initializer on each
// exported call. The audio state persists across all entry points.
[[clang::require_constant_initialization]] static texel::Engine engine{};
static texel::Detail detail;
static unsigned char state[texel::MaxPatchBytes];
static float l[1024], r[1024];
unsigned char* patch() { return state; }
float* left() { return l; }
float* right() { return r; }
int load(unsigned size) {
    texel::Patch p;
    if (!texel::decode(p, state, size, &detail)) return 0;
    engine.setPatch(p, &detail);
    return 1;
}
void reset(double rate) { engine.reset(rate); }
void param(int i, float value) { engine.set(i, value); }
void on(int key, float velocity, int id) { engine.on(key, velocity, id); }
void bend(float semitones, int id) { engine.bend(semitones, id); }
void pressure(float value, int id) { engine.pressure(value, id); }
void wheel(float value) { engine.wheel(value); }
void pedal(int down) { engine.pedal(down != 0); }
void off(int key, int id) { engine.off(key, id); }
int active() { return engine.active() ? 1 : 0; }
void process(int n) { if (n > 0 && n <= 1024) engine.render(l, r, n); }
}
