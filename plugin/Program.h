// SPDX-License-Identifier: MIT
#pragma once
#include "Texel.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <memory>
#include <vector>

namespace texel::plugin {

// TXP1 stores a validated performance plan and the builder's editable copy.
// Only the binary section participates in playback. It contains no paths,
// external resources, or executable code. Parse once on the control thread.
struct ProgramData {
    static constexpr unsigned Magic = 0x31505854u, Header = 256, Limit = 22 * 1024 * 1024;
    static constexpr int Frames = 60000, Layers = 78, MaxPoints = 1024;
    enum Kind { Keys = 1, Kit, Body, Phase, Grains };
    using Byte = binary::Byte;
    struct Point {
        double t, x, y;
    };
    struct Pcm {
        const Byte* data;
        double scale;
        int frames;

        double sample(int side, int pos) const {
            if (pos < 0 || pos >= frames)
                return 0;
            const int i = int(small(data + 4 * pos + 2 * side));
            return scale * (i < 32768 ? i : i - 65536);
        }
        double at(int side, double position) const {
            if (!(position >= 0 && position < frames))
                return 0;
            const int i = int(position);
            const double a = sample(side, i);
            return a + (sample(side, i + 1) - a) * (position - i);
        }
    };
    struct Layer {
        int key, velocity, variant;
        unsigned end, jump, fade;
        double level, correlation;
        Pcm pcm;
    };

    std::vector<Byte> bytes;
    Kind kind{};
    unsigned flags{}, repeats{}, count{}, points{}, root{}, seed{};
    Layer layers[Layers]{};
    Point path[MaxPoints]{};
    Pcm grain[2][5]{};
    double knobs[4]{};
    Patch excitation{};
    Detail detail{};

    bool motion() const { return kind >= Body; }
    static double number(const Byte* p) {
        double x;
        static_assert(sizeof(x) == 8);
        std::memcpy(&x, p, 8);
        return x;
    }
    bool parse(Patch& patch) {
        using namespace binary;
        static_assert(112 + 4 * Parameters == Header);
        if (bytes.size() < Header + 4 || bytes.size() > Limit)
            return false;
        const auto* p = bytes.data();
        const auto size = unsigned(bytes.size());
        if (word(p) != Magic || word(p + 4) != size || word(p + size - 4) != checksum(p, size))
            return false;
        const unsigned code = word(p + 8);
        if (code < Keys || code > Grains)
            return false;
        kind = Kind(code);
        flags = word(p + 12);
        repeats = word(p + 16);
        count = word(p + 20);
        root = word(p + 24);
        seed = word(p + 28);
        const auto json = word(p + 32);
        const auto state = word(p + 36);
        points = word(p + 40);
        if (root > 127 || !seed || word(p + 44) || json < 18 || json > 2 * 1024 * 1024 ||
            json > size - Header - 4 || state > MaxPatchBytes || points > MaxPoints || count > Layers ||
            repeats > 6)
            return false;
        if (motion()) {
            if (points < 2 || count || repeats || flags || (kind == Grains ? state != 0 : state < PatchBytes))
                return false;
        } else if (!count || !repeats || points || state || flags > 3 || (kind == Kit && (flags & 2)))
            return false;
        constexpr unsigned grainBytes = 4 * 2 * (192000 + 96000 + 48000 + 24000 + 12000);
        // Each term is bounded above before evaluating this sum.
        if (size != Header + json + 4 + state + points * 24 + count * (24 + Frames * 4) +
                        (kind == Grains ? grainBytes : 0))
            return false;
        const auto* model = p + size - 4 - json;
        if (std::memcmp(model, motion() ? "{\"format\":\"TXM1\"," : "{\"format\":\"TXI1\",", 17) ||
            model[json - 1] != '}')
            return false;
        for (unsigned i = 0; i < json; ++i)
            if (model[i] < 32 || model[i] > 126)
                return false;
        bool end = false, visible = false;
        for (int i = 0; i < 32; ++i) {
            const auto c = p[i + 48];
            if (!c)
                end = true;
            else if (end || c < 32 || c > 126)
                return false;
            if (c > 32)
                visible = true;
            patch.name[i] = char(c);
        }
        if (!visible || !end)
            return false;
        for (int i = 0; i < 4; ++i) {
            knobs[i] = number(p + 80 + i * 8);
            if (!(knobs[i] >= 0 && knobs[i] <= 1))
                return false;
        }
        const Byte* src = p + 112;
        if (!read(src, patch.params, 0, 1) ||
            !(patch.params[Mode] == 0 || patch.params[Mode] == .5f || patch.params[Mode] == 1) ||
            !(patch.params[Loop] == 0 || patch.params[Loop] == 1))
            return false;
        patch.root = float(root);
        patch.seed = seed;
        patch.extended = true;
        bool visited[6][128]{};
        for (unsigned j = 0; j < count; ++j) {
            auto& z = layers[j];
            z.key = src[0];
            z.velocity = src[1];
            z.variant = src[2];
            z.level = real(src + 4);
            z.correlation = real(src + 8);
            z.end = word(src + 16);
            z.jump = small(src + 20);
            z.fade = small(src + 22);
            if (z.end > Frames - 128 || z.jump < 128 || !z.fade || z.fade > z.jump || z.jump + z.fade > z.end)
                return false;
            z.pcm = {src + 24, real(src + 12), Frames};
            if (src[3] || z.key > 127 || z.velocity < 1 || z.velocity > 127 || unsigned(z.variant) >= repeats ||
                !(z.level >= 1e-12 && z.level <= 1) || !(z.correlation >= -.451 && z.correlation <= 1) ||
                !(z.pcm.scale >= 1e-16 && z.pcm.scale <= 1. / 32000))
                return false;
            if (j) {
                const auto& a = layers[j - 1];
                if (z.key == a.key && z.variant == a.variant &&
                    (z.end != a.end || z.jump != a.jump || z.fade != a.fade))
                    return false;
                if (z.variant < a.variant ||
                    (z.variant == a.variant && (z.key < a.key || (z.key == a.key && z.velocity <= a.velocity))))
                    return false;
            }
            visited[z.variant][z.key] = true;
            src += 24 + Frames * 4;
        }
        if (count && !visited[0][root])
            return false;
        for (unsigned v = 1; v < repeats; ++v)
            for (int i = 0; i < 128; ++i)
                if (visited[v][i] != visited[0][i])
                    return false;
        for (unsigned i = 0; i < points; ++i) {
            auto& a = path[i];
            a = {number(src), number(src + 8), number(src + 16)};
            if (!(a.x >= 0 && a.x <= 1 && a.y >= 0 && a.y <= 1 && a.t <= 12 &&
                  (i ? a.t > path[i - 1].t : a.t == 0)))
                return false;
            src += 24;
        }
        if (points && path[points - 1].t < .04)
            return false;
        if (kind == Grains)
            for (auto& bank : grain) {
                int n = 192000;
                for (auto& band : bank) {
                    band = {src, 1. / 32767, n};
                    src += n * 4;
                    n /= 2;
                }
            }
        if (state && !decode(excitation, src, state, &detail))
            return false;
        patch.duration = points ? float(path[points - 1].t) : 1.25f;
        for (int i = 0; i < Points; ++i) {
            const double t = double(i) / (Points - 1);
            if (count) {
                const auto& pcm = layers[0].pcm;
                const int from = int(t * t * (Frames - 1));
                double peak = 0;
                for (int j = from; j < std::min(Frames, from + 240); ++j)
                    peak = std::max(peak, std::abs(pcm.sample(0, j)));
                patch.envelope[i] = float(peak);
            } else
                patch.envelope[i] = float(path[int(t * t * (points - 1))].y);
        }
        return src + state == model;
    }
};

} // namespace texel::plugin
