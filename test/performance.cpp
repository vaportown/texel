// SPDX-License-Identifier: MIT
#include "Performance.h"
#include <cassert>
#include <cstdio>
#include <iostream>

using namespace texel;
using namespace texel::plugin;

int main() {
    unsigned size;
    if (std::fread(&size, 1, 4, stdin) != 4 || size < ProgramData::Header || size > ProgramData::Limit)
        return 1;
    std::vector<unsigned char> bytes(size);
    if (std::fread(bytes.data(), 1, size, stdin) != size || std::getc(stdin) != EOF)
        return 1;
    Patch patch{};
    auto prepared = std::make_unique<Prepared>();
    assert(prepared->load(bytes, patch));
    assert(prepared->save(patch) == bytes);
    auto check = std::make_unique<ProgramData>();
    // Truncation, forged counts, and nonfinite controls must be rejected
    // without dereferencing untrusted offsets in the variable length data.
    for (unsigned i : {0u, 1u, 7u, 8u, 255u, 256u, size / 2, size - 1}) {
        check->bytes.assign(bytes.begin(), bytes.begin() + i);
        assert(!check->parse(patch));
    }
    for (unsigned i : {0u, 4u, 8u, 12u, 16u, 20u, 24u, 32u, 36u, 40u, 44u, 48u, 84u, 112u, 252u, 256u}) {
        check->bytes = bytes;
        auto* b = check->bytes.data();
        binary::put(b + i, 0xffffffff);
        binary::put(b + size - 4, binary::checksum(b, size));
        Patch scratch{};
        assert(!check->parse(scratch));
    }
    auto& engine = *prepared->player;
    engine.setPatch(patch, 48000);
    engine.on(72, 112.f / 127, 1);
    double power = 0;
    float l[509], r[509];
    for (int n = 0; n < 28000; n += 509) {
        engine.render(l, r, 509);
        for (int i = 0; i < 509; i++)
            if (n + i >= 1000 && n + i < 28000)
                power += l[i] * l[i];
    }
    std::cout << power / 27000 << "\n";
    for (double rate : {8000., 44100., 48000., 96000., 192000., 384000.}) {
        engine.reset(rate);
        assert(!engine.active());
        engine.pedal(true);
        for (int i = 0; i < 16; i++) {
            const int key = i % 2 ? 127 : 0;
            engine.on(key, .8f, i);
            engine.bend(i % 2 ? 48 : -48, i);
            engine.pressure(.5f, i);
            engine.wheel(.8f);
            engine.set(i % Parameters, .25f);
            engine.render(l, r, 113);
            for (int k = 0; k < 113; k++)
                assert(std::abs(l[k]) <= 1 && std::abs(r[k]) <= 1);
            engine.off(key, i);
        }
        engine.pedal(false);
        for (int i = 0; i < 64; i++) {
            engine.render(l, r, 509);
            for (int k = 0; k < 509; k++)
                assert(std::abs(l[k]) <= 1 && std::abs(r[k]) <= 1);
        }
        engine.reset(rate);
        assert(!engine.render(l, r, 509));
        for (int i = 0; i < 509; i++)
            assert(l[i] == 0 && r[i] == 0);
    }
}
