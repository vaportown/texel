// SPDX-License-Identifier: MIT
#include "Texel.h"
#include <vector>
#include <memory>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <cstring>

using namespace texel;
using Bytes = std::vector<unsigned char>;

static Bytes bytes(const Patch& p, const Detail& extra) {
    Bytes b(encodedBytes(p, &extra));
    assert(!encode(p, b.data(), b.size()-1, &extra));
    assert(encode(p, b.data(), b.size(), &extra) == b.size());
    return b;
}

static void reject(Patch& p, Detail& extra, const Bytes& bad) {
    const Bytes original = bytes(p, extra);
    assert(!decode(p, bad.data(), bad.size(), &extra));
    assert(bytes(p, extra) == original);
}

static void repair(Bytes& b) {
    binary::put(b.data() + b.size() - 4, binary::checksum(b.data(), b.size()));
}

static void quietFilterTails() {
    for (int effect : {Cutoff, Drive}) {
        dsp::Shaper shape{};
        Patch p{};
        for (int i = 0; i < Parameters; ++i) p.params[i] = Initial[i];
        p.params[effect] = .8f;
        shape.reset(p.params, 48000);
        assert(!shape.unsettled());
        float l = 1e-12f, r = 0;
        shape.tick(l, r, p.params, 48000);
        assert(!shape.active() && shape.unsettled());
        int last = -1;
        for (int i = 0; i < 256; ++i) {
            const bool idle = !shape.unsettled();
            l = r = 0;
            shape.tick(l, r, p.params, 48000);
            if (l || r) { assert(!idle); last = i; }
        }
        assert(last >= 0 && !shape.unsettled());
    }
}

int main() {
    quietFilterTails();
    Bytes b(8);
    while (std::fread(b.data(), 1, 8, stdin) == 8) {
        const auto size = binary::word(b.data() + 4);
        assert(size >= PatchBytes && size <= MaxPatchBytes);
        b.resize(size);
        assert(std::fread(b.data() + 8, 1, size - 8, stdin) == size - 8);
        Patch p{};
        Detail extra;
        assert(decode(p, b.data(), size, &extra));
        assert(bytes(p, extra) == b);
        assert(!decode(p, b.data(), size - 1, &extra));
        assert(!decode(p, nullptr, size, &extra));
        Bytes bad = b;
        bad[80] ^= 1;
        reject(p, extra, bad);
        // Invalid states with valid checksums. Hold the previous patch.
        for (int pos : {0, 4, 8, 36, 40, 44, 48, 52, 56, 84, 88, 280, 472, 11448, 12472}) {
            bad = b;
            binary::put(bad.data() + pos, pos == 48 ? 0 : 0x7fc00001u);
            repair(bad);
            reject(p, extra, bad);
        }
        if (p.extended) {
            bad = b;
            binary::put(bad.data() + PatchBytes - 4 + 4*(Loop-Attack), binary::bits(.5f));
            repair(bad);
            reject(p, extra, bad);
            for (unsigned i = PatchBytes-4; i < ExtendedBytes-4; i += 4) {
                bad = b;
                binary::put(bad.data() + i, 0x7fc00001u);
                repair(bad);
                reject(p, extra, bad);
            }
        } else {
            for (int i = Attack; i < Parameters; ++i) assert(p.params[i] == Initial[i]);
            auto changed = p;
            changed.params[Space] = .4f;
            assert(!encode(changed, bad.data(), PatchBytes));
            assert(encodedBytes(changed) == ExtendedBytes);
        }
        if (extra.size) {
            assert(!decode(p, b.data(), size));
            unsigned at = ExtendedBytes - 4;
            const int count = int(small(b.data() + at));
            bad = b;
            bad[at] = 255;
            repair(bad);
            reject(p, extra, bad);
            at += 2;
            for (int i = 0; i <= count + NoiseBands + 1; ++i) {
                bad = b;
                bad[at] = 1;
                bad[at + 1] = 0;
                repair(bad);
                reject(p, extra, bad);
                const auto header = small(b.data() + at);
                const bool locked = i > 0 && i <= count && order(header);
                const auto n = locked ? harmonicCount(header) : header;
                const int stride = !i ? 6 : i > count + NoiseBands ? 4 : locked ? HarmonicStride
                    : i <= count ? ToneStride : 5;
                if ((i == 1 && count) || locked) {
                    bad = b;
                    bad[at] = i == 1 ? 1 : 0;
                    bad[at + 1] = 8;
                    repair(bad);
                    reject(p, extra, bad);
                }
                if (locked) {
                    for (const int parent : {i-1,255}) {
                        bad = b;
                        bad[at+2] = static_cast<unsigned char>(parent);
                        repair(bad);
                        reject(p, extra, bad);
                    }
                    ++at;
                }
                if (n) {
                    bad = b;
                    bad[at + 2 + stride] = bad[at + 3 + stride] = 0;
                    repair(bad);
                    reject(p, extra, bad);
                }
                at += 2 + n * stride;
            }
            assert(at + 4 * NoiseBands == size - 4);
            for (int i = 0; i < NoiseBands; ++i, at += 4) {
                bad = b;
                bad[at] = bad[at + 1] = 0;
                repair(bad);
                reject(p, extra, bad);
                bad = b;
                bad[at + 2] = bad[at];
                bad[at + 3] = bad[at + 1];
                repair(bad);
                reject(p, extra, bad);
            }
        }

        auto owner = std::make_unique<Engine>();
        auto& e = *owner;
        e.reset(48000);
        e.setPatch(p, &extra);
        e.set(-1, .5f);
        e.set(Time, std::nanf(""));
        e.on(128, .75f, 1);
        assert(!e.active());
        float coldL[128], coldR[128];
        for (int j = 0; j < 3; ++j) {
            coldL[127] = coldR[127] = 1;
            assert(!e.render(coldL, coldR, 128));
            for (int i = 0; i < 128; ++i) assert(!coldL[i] && !coldR[i]);
        }
        e.on(int(p.root + .5f), p.params[Sensitivity] == .5f ? 1 : .43f, 1);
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
