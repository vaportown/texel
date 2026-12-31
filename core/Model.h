// SPDX-License-Identifier: MIT
#pragma once

// No platform headers or runtime imports. The VST3 and WebAssembly builds use
// the same little-endian patch reader and the same single-precision decoder.
namespace texel {
enum Parameter { Level, Tune, Color, Motion, Time, Width, Noise, Mode, Parameters };
constexpr float Initial[Parameters] = {.7f, .5f, .5f, .5f, .5f, .5f, .5f, 0};
constexpr int Partials = 12, Bands = 10, Hidden = 48, Outputs = 3 * Partials + 2 * Bands;
constexpr int Weights = (Hidden + 1) * Outputs, Points = 257;
constexpr unsigned PatchBytes = 12480;
static_assert(sizeof(unsigned) == 4 && sizeof(float) == 4 && __CHAR_BIT__ == 8);
static_assert(88 + 4 * (Hidden * 2 + Weights + Points) + 4 == PatchBytes);

struct Patch {
    char name[32];
    float root, duration;
    unsigned seed;
    float correlation;
    float params[Parameters];
    float frequency[Hidden], phase[Hidden], weights[Weights], envelope[Points];
};

namespace binary {
using Byte = unsigned char;
inline unsigned word(const Byte* p) {
    return p[0] | unsigned(p[1]) << 8 | unsigned(p[2]) << 16 | unsigned(p[3]) << 24;
}
inline void put(Byte* p, unsigned n) {
    for (int i = 0; i < 4; i++) p[i] = Byte(n >> (8 * i));
}
inline unsigned checksum(const Byte* p) {
    unsigned crc = ~0u;
    for (unsigned i = 0; i < PatchBytes - 4; ++i) {
        crc ^= p[i];
        for (int j = 0; j < 8; ++j) crc = (crc >> 1) ^ (0xedb88320u & (0u - (crc & 1)));
    }
    return ~crc;
}
inline unsigned bits(float x) {
    unsigned n;
    __builtin_memcpy(&n, &x, 4);
    return n;
}
inline float real(const Byte* p) {
    const unsigned n = word(p);
    float x;
    __builtin_memcpy(&x, &n, 4);
    return x;
}
template<int N> bool read(const Byte*& src, float (&dst)[N], float low, float high) {
    for (float& value : dst) {
        value = real(src);
        if (!(value >= low && value <= high)) return false;
        src += 4;
    }
    return true;
}
template<int N> void write(Byte*& dst, const float (&src)[N]) {
    for (float value : src) {
        put(dst, bits(value));
        dst += 4;
    }
}
} // namespace binary

// Reject invalid inputs before publishing any part of a replacement patch.
inline bool decode(Patch& out, const unsigned char* data, unsigned size) {
    using namespace binary;
    if (!data || size != PatchBytes || word(data) != 0x314c5854u || word(data + 4) != size ||
        word(data + size - 4) != checksum(data)) return false;
    Patch p;
    bool visible = false, done = false;
    for (int i = 0; i < 32; ++i) {
        Byte c = data[8 + i];
        if (!c) done = true;
        else if (done || c < 32 || c > 126) return false;
        if (c > 32) visible = true;
        p.name[i] = char(c);
    }
    p.root = real(data + 40);
    p.duration = real(data + 44);
    p.seed = word(data + 48);
    p.correlation = real(data + 52);
    if (!done || !visible || !p.seed || !(p.root >= 0 && p.root <= 127) ||
        !(p.duration >= .04f && p.duration <= 8) ||
        !(p.correlation >= -1 && p.correlation <= 1)) return false;
    const Byte* f = data + 56;
    if (!read(f, p.params, 0, 1) ||
        !(p.params[Mode] == 0 || p.params[Mode] == .5f || p.params[Mode] == 1) ||
        !read(f, p.frequency, -256, 256) || !read(f, p.phase, -256, 256) ||
        !read(f, p.weights, -64, 64) || !read(f, p.envelope, 0, 1)) return false;
    out = p;
    return true;
}

inline void encode(const Patch& p, unsigned char* data) {
    using namespace binary;
    put(data, 0x314c5854u);
    put(data + 4, PatchBytes);
    for (int i = 0; i < 32; ++i) data[8 + i] = Byte(p.name[i]);
    put(data + 40, bits(p.root));
    put(data + 44, bits(p.duration));
    put(data + 48, p.seed);
    put(data + 52, bits(p.correlation));
    Byte* f = data + 56;
    write(f, p.params);
    write(f, p.frequency);
    write(f, p.phase);
    write(f, p.weights);
    write(f, p.envelope);
    put(f, checksum(data));
}
} // namespace texel
