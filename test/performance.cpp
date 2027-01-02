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
                power += double(l[i]) * l[i];
    }
    std::cout << power / 27000 << "\n";
    const auto& data = prepared->data;
    const auto play = [&](int n) {
        std::vector<float> a(n), b(n);
        engine.render(a.data(), b.data(), n);
        return a;
    };
    if (data.count) {
        for (unsigned i : {16u, 20u}) {
            check->bytes = bytes;
            auto* b = check->bytes.data();
            binary::put(b + ProgramData::Header + i, 0xffffffff);
            binary::put(b + size - 4, binary::checksum(b, size));
            Patch scratch{};
            assert(!check->parse(scratch));
        }
    }
    if (data.kind == ProgramData::Phase) {
        // Texture always excites at the root, even for a different trigger.
        const auto tail = [&](int key) {
            engine.setPatch(patch, 48000);
            engine.set(Mode, 1);
            engine.set(Neural, 1);
            engine.on(key, 1, 41);
            play(19200);
            engine.off(key, 41);
            return play(32000);
        };
        assert(tail(data.root) == tail(data.root + 3));
    }
    if (data.flags & 2) {
        engine.setPatch(patch, 48000);
        const int root = int(data.root);
        engine.set(Glide, 1);
        engine.on(root, 1, 0);
        const auto held = play(144000);
        if (root < 69) {
            const unsigned loop = data.layers[0].jump;
            const unsigned span = (96000 / loop) * loop;
            double sum = 0;
            int crossings = 0;
            for (unsigned i = unsigned(held.size()) - span; i < held.size(); ++i) {
                sum += held[i];
                crossings += held[i] > 0 && held[i - 1] <= 0;
            }
            assert(std::abs(sum / span) < .0001);
            const double pitch = 440 * std::exp2((root - 69) / 12.);
            assert(std::abs(crossings * 48000. / span / pitch - 1) < .005);
        }
        for (unsigned i = 960; i + 1440 <= held.size(); i += 1440) {
            float energy = 0;
            for (unsigned j = 0; j < 1440; ++j)
                energy += held[i + j] * held[i + j];
            assert(energy > .5f);
        }
        engine.off(root, 0);
        play(24000);
        engine.on(48, 1, 1);
        play(5000);
        engine.off(48, 1);
        play(89600);
        assert(!engine.active());
        engine.on(root, 1, 2);
        const auto fresh = play(5120);
        assert(std::equal(fresh.begin(), fresh.end(), held.begin()));
    }
    if (data.count == 2) {
        for (int v : {73, 74, 75, 92, 93}) {
            engine.setPatch(patch, 48000);
            engine.on(69, v / 127.f, 1);
            const auto wave = play(9600);
            int crossings = 0;
            for (unsigned i = 1; i < wave.size(); ++i)
                if (wave[i] > 0 && wave[i - 1] <= 0)
                    ++crossings;
            assert(std::abs(crossings - (v <= 74 ? 52 : 156)) <= 1);
        }
    }
    engine.setPatch(patch, 48000);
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
