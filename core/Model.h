// SPDX-License-Identifier: MIT
#pragma once
#include "Detail.h"

// No platform headers or runtime imports. The VST3 and WebAssembly builds use
// the same little-endian patch reader and the same single-precision decoder.
namespace texel {
enum Parameter {
    Level, Tune, Color, Motion, Time, Width, Noise, Mode,
    Attack, Decay, SustainLevel, Release, Cutoff, Resonance, Drive,
    Rate, Vibrato, Tremolo, Autopan, Sweep, Glide, Neural,
    Chorus, Delay, Feedback, Echo, Size, Damping, Space,
    Sensitivity, Touch, KeyTime, KeyPan, Loop, Taper, Drift, Parameters
};
constexpr float Initial[Parameters] = {
    .7f, .5f, .5f, .5f, .5f, .5f, .5f, 0,
    0, .35f, 1, .5f, 1, 0, 0,
    .55f, 0, 0, 0, 0, 0, 0,
    0, .5f, .35f, 0, .45f, .55f, 0,
    .5f, 0, 0, 0, 1, 0, 0
};
constexpr int Partials = 12, Bands = 10, Hidden = 48, Outputs = 3 * Partials + 2 * Bands;
constexpr int Weights = (Hidden + 1) * Outputs, Points = 257;
constexpr unsigned PatchBytes = 12480, ExtendedBytes = PatchBytes + 4 * (Parameters - Attack);
constexpr unsigned MaxPatchBytes = ExtendedBytes + MaxDetail;
static_assert(Attack == 8 && Parameters == 36);
static_assert(sizeof(unsigned) == 4 && sizeof(float) == 4 && __CHAR_BIT__ == 8);
static_assert(88 + 4 * (Hidden * 2 + Weights + Points) + 4 == PatchBytes);

struct Patch {
    bool extended;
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
// Slicing by eight keeps the checksum on a maximum-size worklet
// message shorter than a render quantum. The tables are compile-time data.
struct CrcTable {
    unsigned value[8][256]{};
    constexpr CrcTable() {
        for (unsigned i = 0; i < 256; ++i) {
            unsigned c = i;
            for (auto& row : value) {
                for (int j = 0; j < 8; ++j) c = (c >> 1) ^ (0xedb88320u & (0u - (c & 1)));
                row[i] = c;
            }
        }
    }
};
inline constexpr CrcTable crcTable{};
inline unsigned checksum(const Byte* p, unsigned size = PatchBytes) {
    const auto& table = crcTable.value;
    unsigned crc = ~0u;
    const auto* end = p + size - 4;
    while (end - p >= 8) {
        const unsigned x = crc ^ word(p);
        crc = table[7][x & 255] ^ table[6][(x >> 8) & 255] ^ table[5][(x >> 16) & 255] ^
              table[4][x >> 24] ^ table[3][p[4]] ^ table[2][p[5]] ^ table[1][p[6]] ^ table[0][p[7]];
        p += 8;
    }
    while (p < end) crc = table[0][(crc ^ *p++) & 255] ^ (crc >> 8);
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
inline bool read(const Byte*& src, float* dst, int count, float low, float high) {
    for (int i = 0; i < count; ++i) {
        auto& value = dst[i];
        value = real(src);
        if (!(value >= low && value <= high)) return false;
        src += 4;
    }
    return true;
}
template<int N> bool read(const Byte*& src, float (&dst)[N], float low, float high) {
    return read(src, dst, N, low, high);
}
template<int N> void write(Byte*& dst, const float (&src)[N], int start = 0, int end = N) {
    for (int i = start; i < end; ++i) {
        put(dst, bits(src[i]));
        dst += 4;
    }
}
} // namespace binary

// Reject invalid inputs before publishing any part of a replacement patch.
inline bool decode(Patch& out, const unsigned char* data, unsigned size, Detail* detail = nullptr) {
    using namespace binary;
    if (!data || size < PatchBytes || size > MaxPatchBytes || word(data + 4) != size) return false;
    const bool extended = size != PatchBytes;
    if (extended && size < ExtendedBytes) return false;
    const unsigned extra = extended ? size - ExtendedBytes : 0;
    if (word(data) != (extended ? 0x324c5854u : 0x314c5854u) ||
        word(data + size - 4) != checksum(data, size)) return false;
    if (extra && (!detail || !validDetail(data + ExtendedBytes - 4, extra))) return false;
    Patch p;
    p.extended = extended;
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
        !(p.duration >= .04f && p.duration <= (extra ? 30 : 8)) ||
        !(p.correlation >= -1 && p.correlation <= 1)) return false;
    const Byte* f = data + 56;
    if (!read(f, p.params, Attack, 0, 1) ||
        !(p.params[Mode] == 0 || p.params[Mode] == .5f || p.params[Mode] == 1) ||
        !read(f, p.frequency, -256, 256) || !read(f, p.phase, -256, 256) ||
        !read(f, p.weights, -64, 64) || !read(f, p.envelope, 0, 1)) return false;
    if (extended) {
        if (!read(f, p.params + Attack, Parameters - Attack, 0, 1) ||
            !(p.params[Loop] == 0 || p.params[Loop] == 1)) return false;
    } else {
        for (int i = Attack; i < Parameters; ++i) p.params[i] = Initial[i];
    }
    if (detail) {
        detail->size = extra;
        if (extra) __builtin_memcpy(detail->bytes, f, extra);
    }
    out = p;
    return true;
}

inline unsigned encodedBytes(const Patch& p, const Detail* detail = nullptr) {
    if (detail && detail->size) return ExtendedBytes + detail->size;
    if (p.extended) return ExtendedBytes;
    for (int i = Attack; i < Parameters; ++i) if (p.params[i] != Initial[i]) return ExtendedBytes;
    return PatchBytes;
}

inline unsigned encode(const Patch& p, unsigned char* data, unsigned capacity, const Detail* detail = nullptr) {
    using namespace binary;
    if (detail && detail->size > MaxDetail) return 0;
    const unsigned size = encodedBytes(p, detail);
    if (size > capacity || !data) return 0;
    const bool extended = size != PatchBytes;
    put(data, extended ? 0x324c5854u : 0x314c5854u);
    put(data + 4, size);
    for (int i = 0; i < 32; ++i) data[8 + i] = Byte(p.name[i]);
    put(data + 40, bits(p.root));
    put(data + 44, bits(p.duration));
    put(data + 48, p.seed);
    put(data + 52, bits(p.correlation));
    Byte* f = data + 56;
    write(f, p.params, 0, Attack);
    write(f, p.frequency);
    write(f, p.phase);
    write(f, p.weights);
    write(f, p.envelope);
    if (extended) write(f, p.params, Attack);
    if (detail && detail->size) __builtin_memcpy(f, detail->bytes, detail->size);
    put(data + size - 4, checksum(data, size));
    return size;
}
} // namespace texel
