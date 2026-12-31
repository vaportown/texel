// SPDX-License-Identifier: MIT
#include "Texel.h"
#include <array>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <cstring>

using namespace texel;
using Bytes = std::array<unsigned char, PatchBytes>;

static Bytes bytes(const Patch& p) {
    Bytes b{};
    encode(p, b.data());
    return b;
}

static void reject(Patch& p, const Bytes& bad) {
    const Bytes original = bytes(p);
    assert(!decode(p, bad.data(), bad.size()));
    assert(bytes(p) == original);
}

int main() {
    Bytes b{};
    while (std::fread(b.data(), 1, b.size(), stdin) == b.size()) {
        Patch p{};
        assert(decode(p, b.data(), b.size()));
        assert(bytes(p) == b);
        assert(!decode(p, b.data(), b.size() - 1));
        assert(!decode(p, nullptr, b.size()));
        Bytes bad = b;
        bad[80] ^= 1;
        reject(p, bad);
        // Invalid states with valid checksums. Hold the previous patch.
        for (int pos : {0, 4, 8, 36, 40, 44, 48, 52, 56, 84, 88, 280, 472, 11448, 12472}) {
            bad = b;
            binary::put(bad.data() + pos, pos == 48 ? 0 : 0x7fc00001u);
            binary::put(bad.data() + PatchBytes - 4, binary::checksum(bad.data()));
            reject(p, bad);
        }

        Engine e;
        e.reset(48000);
        e.setPatch(p);
        e.set(-1, .5f);
        e.set(Time, std::nanf(""));
        e.on(128, .75f, 1);
        assert(!e.active());
        e.on(int(p.root + .5f), 1, 1);
        assert(e.active());
        for (int i = 0; i < 160; ++i) {
            float left[257], right[257];
            e.render(left, right, 257);
            for (int j = 0; j < 257; ++j) {
                assert(std::abs(left[j]) <= 1 && std::abs(right[j]) <= 1);
            }
            assert(std::fwrite(left, sizeof(float), 257, stdout) == 257);
            assert(std::fwrite(right, sizeof(float), 257, stdout) == 257);
        }
        e.reset(384000);
        e.set(Level, 1);
        for (int i = 0; i < 20; ++i) e.on(127 - i, 1, i);
        for (int i = 0; i < 20; ++i) e.off(127 - i, i);
        float left[1024], right[1024];
        for (int i = 0; i < 30; ++i) e.render(left, right, 1024);
    }
    return std::feof(stdin) ? 0 : 1;
}
