// SPDX-License-Identifier: MIT
#pragma once

namespace texel {
constexpr int Tones = 48, PartialLimit = 192, NoiseBands = 24, ToneStride = 11, HarmonicStride = 8;
constexpr unsigned TrackLimit = 1024, EnvelopeLimit = 2048, GainLimit = 8192;
constexpr unsigned MaxDetail = 2 * (3 + Tones + NoiseBands) + 10 * EnvelopeLimit + 4 * NoiseBands +
    (ToneStride * Tones + 5 * NoiseBands) * 256;

inline unsigned small(const unsigned char* p) {
    return p[0] | (unsigned(p[1]) << 8);
}

// A count above 2047 describes a harmonic. Its next byte names the
// earlier free tone whose frequency and phase it follows.
inline unsigned order(unsigned header) { return header >= 2048 ? header >> 10 : 0; }
inline unsigned harmonicCount(unsigned header) { return (header & 1023) + 1; }

// Keep the variable-size extension in the owning host's fixed storage. A
// voice only borrows curves from the currently selected, immutable state.
struct Detail {
    unsigned size = 0;
    unsigned char bytes[MaxDetail]{};
    void assign(const Detail& other) {
        size = other.size;
        __builtin_memcpy(bytes, other.bytes, size);
    }
};

// Each curve has its own ordered time grid. Check every length and time
// before copying any part of the extension into the live state.
inline bool validDetail(const unsigned char* bytes, unsigned size) {
    if (size < 2 || size > MaxDetail) return false;
    const int count = int(small(bytes));
    if (count > PartialLimit) return false;
    unsigned at = 2;
    bool carrier[PartialLimit]{};
    int independent = 0;
    for (int i = 0; i <= count + NoiseBands + 1; ++i) {
        if (at + 2 > size) return false;
        const unsigned header = small(bytes + at);
        const bool tone = i > 0 && i <= count;
        const bool locked = tone && order(header);
        const unsigned n = locked ? harmonicCount(header) : header;
        at += 2;
        if (locked) {
            if (at >= size || bytes[at] >= i - 1 || !carrier[bytes[at]]) return false;
            ++at;
        } else if (tone && n) {
            if (++independent > Tones) return false;
            carrier[i-1] = true;
        }
        if (!n && i) continue;
        const bool level = i == 0 || i > count + NoiseBands;
        const unsigned stride = i == 0 ? 6 : level ? 4 : locked ? HarmonicStride
            : tone ? ToneStride : 5;
        if (n < 2 || n > (i == 0 ? GainLimit : level ? EnvelopeLimit : TrackLimit) || at + stride * n > size) return false;
        int last = -1;
        for (unsigned j = 0; j < n; ++j, at += stride) {
            const int time = int(small(bytes + at));
            if (j ? time <= last : time != 0) return false;
            last = time;
        }
        if (last != 65535) return false;
    }
    if (at + 4 * NoiseBands != size) return false;
    for (int i = 0; i < NoiseBands; ++i, at += 4) {
        const unsigned lo = small(bytes + at), hi = small(bytes + at + 2);
        if (lo < 16 || hi > 20000 || hi < lo + 8) return false;
    }
    return true;
}
} // namespace texel
