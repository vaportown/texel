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

static texel::Engine engine;
static unsigned char state[texel::PatchBytes];
static float l[1024], r[1024];
unsigned char* patch() { return state; }
float* left() { return l; }
float* right() { return r; }
int load() {
    texel::Patch p;
    if (!texel::decode(p, state, sizeof(state))) return 0;
    engine.setPatch(p);
    return 1;
}
void reset(double rate) { engine.reset(rate); }
void param(int i, float value) { engine.set(i, value); }
void on(int key, float velocity, int id) { engine.on(key, velocity, id); }
void off(int key, int id) { engine.off(key, id); }
int active() { return engine.active() ? 1 : 0; }
void process(int n) { if (n > 0 && n <= 1024) engine.render(l, r, n); }
}
