// SPDX-License-Identifier: MIT
#pragma once
#include "Dsp.h"

namespace texel {
namespace dsp {
template<class Real> struct Filter {
    Real gain, a1, a2;
    void setup(float low, float high, float rate) {
        const float top = clip(high, 0, rate * .47f);
        if (low >= top) { gain = a1 = a2 = 0; return; }
        const float center = root(low * top);
        const float phase = center / rate;
        const float a = sine(phase) * (top - low) / (2 * center);
        // Normalize each band for a white input of unit variance.
        gain = root(a / (1 + a));
        if constexpr (sizeof(Real) == sizeof(float)) {
            // Preserve the TXL1 filter and its rounding at the root.
            a1 = 2 * sine(phase + .25f) / (1 + a);
        } else {
            // A low key at 384 kHz can move a pole within one float
            // ulp of unity. Keep the small distance from DC in double.
            const double s = sine(.5f * phase);
            a1 = 2 * (1 - 2 * s * s) / (1 + double(a));
        }
        a2 = (Real(a) - 1) / (1 + Real(a));
    }
};
template<class Real> struct Resonator {
    Real u, v;
    float tick(const Filter<Real>& f, float x) {
        const Real y = x * f.gain + u;
        u = v + f.a1 * y;
        v = f.a2 * y - x * f.gain;
        return float(y);
    }
};

template<class Real> struct NoiseBank {
    Filter<Real> bands[Bands];
    Resonator<Real> state[Bands][2];
    void clear() {
        for (auto& pair : state) for (auto& f : pair) f = {};
    }
    void setup(float rate) {
        constexpr float edges[Bands + 1] = {30, 90, 180, 350, 660, 1200, 2100, 3500, 5500, 8300, 13500};
        for (int i = 0; i < Bands; ++i) bands[i].setup(edges[i], edges[i + 1], rate);
        clear();
    }
    void mix(float& l, float& r, const float* a, unsigned& seed, float correlation, float spread) {
        for (int k = 0; k < Bands; ++k, a += 2) {
            const float t = state[k][0].tick(bands[k], white(seed));
            const float u = state[k][1].tick(bands[k], white(seed));
            l += t * a[0];
            r += (correlation * t + spread * u) * a[1];
        }
    }
};

// Each spectral frame comes from 48 learned sine units and one linear
// projection. The stored envelope sets total RMS, including silent gaps.
struct Frame { float value[Outputs]; };
inline void evaluate(const Patch& p, float position, Frame& frame) {
    float h[Hidden];
    const float x = root(clip(position, 0, 1));
    for (int i = 0; i < Hidden; ++i) h[i] = sine(x * p.frequency[i] + p.phase[i]);
    const float* w = p.weights;
    for (float& output : frame.value) {
        float y = *w++;
        for (float v : h) y += v * *w++;
        output = y;
    }
    float power = 0;
    for (int i = 0; i < Outputs; i++) {
        if (i < Partials * 3 && i % 3 == 0) continue;
        float& a = frame.value[i];
        a = clip(a, 0, 1);
        power += a * a;
    }
    const float t = x * (Points - 1);
    const int k = t >= Points - 1 ? Points - 2 : int(t);
    const float level = p.envelope[k] + (p.envelope[k + 1] - p.envelope[k]) * (t - k);
    const float gain = level * root(2.f / (power + .000001f));
    for (int i = 0; i < Outputs; i++) {
        if (i >= Partials * 3 || i % 3) frame.value[i] *= gain;
    }
}

struct Voice : Note {
    int remaining, attackSamples;
    unsigned seed;
    float clock, age, slope, release, direction;
    double gate;
    float phase[Partials];
    Frame current, target, delta;
    NoiseBank<float> fixed;
    NoiseBank<double> keyed;

    void clearNoise() {
        if (track) keyed.clear();
        else fixed.clear();
    }
    void start(int note, int identifier, float strength, const Patch& p, unsigned order, float rate) {
        alive = true;
        releasing = latched = false;
        key = note;
        id = identifier;
        mode = int(p.params[Mode] * 2);
        serial = order;
        seed = p.seed;
        strike(p, strength);
        age = clock = 0;
        release = direction = 1;
        gate = 1;
        remaining = attackSamples = 0;
        for (float& x : phase) x = float(next(seed) >> 8) / 16777216.f;
        if (track) keyed.setup(filterRate(rate));
        else fixed.setup(rate);
    }

    float octaves(const Patch& p) const {
        return (p.params[Tune] - .5f) * 4 + (mode == 2 ? 0.f : (key - p.root) / 12.f) +
            (tuning + global.bend + gesture.pitch(p.params,global.wheel) + detune) / 12;
    }
    void project(const Patch& p, const float* param, float rate,
                 float progress, float elapsed, float octaves, int samples, bool first) {
        // Land exactly on the previous target. Repeated floating-point
        // increments can otherwise leave a silent pause at subnormal level.
        if (!first) current = target;
        evaluate(p, progress, target);
        const float motion = 2 * param[Motion];
        const float color = Note::color(param);
        const float depth = motion * (mode == 2 ? .22f : .06f);
        const float level = (1 + .35f*intensity()) *
            (param[Level] <= .7f ? param[Level] / .7f : 1 + (param[Level] - .7f) / .3f);
        float* a = target.value;
        for (int i = 0; i < Partials; i++, a += 3) {
            const float hz = exp2(clip(a[0] + octaves, 0, 22));
            const float slopeHz = clip((a[0] - 9.8f) * .25f, -1, 1);
            const float band = clip((.49f - hz / rate) * 20, 0, 1) * clip((hz - 8) / 15, 0, 1);
            const float shimmer = 1 + depth * sine(i * .382f + elapsed * (.19f + .071f * i));
            const float gain = level * band * exp2(slopeHz * color) * shimmer;
            a[0] = clip(hz / rate, 0, .49f);
            a[1] *= gain;
            a[2] *= gain;
        }
        for (int i = 0; i < Bands; i++, a += 2) {
            const float flutter = 1 + depth * sine(.27f * i + elapsed * (.49f + .17f * i));
            const float tilt = (i - 4.5f) / 4.5f;
            const float gain = level * (2 * param[Noise]) * exp2(color * tilt) * flutter;
            a[0] *= gain;
            a[1] *= gain;
        }
        for (int i = 0; i < Outputs; i++) {
            if (first) current.value[i] = target.value[i];
            delta.value[i] = (target.value[i] - current.value[i]) / samples;
        }
    }

    // Advance on a control clock independent of the host buffer size.
    void update(const Patch& p, const float* param, float rate, float sustainStart, float sustainEnd) {
        const float length = p.duration * stretch(param);
        const float progress = clip(clock, 0, 1);
        // Follow a short attack more closely than the body. Time automation
        // changes the rate of travel without moving the current position.
        const int samples = int(rate * clip(length * .006f, .0005f, age < .030f ? .001f : .004f));
        remaining = samples;
        project(p, param, rate, progress, age, octaves(p), samples, age == 0);
        const float seconds = samples / rate;
        slope = 1.f / (rate * (mode == 2 ? .096f : .24f));
        gesture.advance(param, seconds);
        age += seconds;
        clock += direction * (seconds / length);
        if (once) {
            if (clock >= 1) {
                // End in silence even for a hit fitted from a hard cut.
                releasing = true;
                slope = 1.f / samples;
            }
        } else {
            // Notes sustain in the body. A texture traverses the whole
            // learned shape. Keep oscillator phase and noise history intact.
            const float end = mode == 1 ? sustainEnd : 1.f;
            const float start = mode == 1 ? sustainStart : .025f;
            if (direction > 0 && clock >= end) { clock = end; direction = -1; }
            else if (direction < 0 && clock <= start) { clock = start; direction = 1; }
        }
    }

    void sample(float& l, float& r, const Patch& p, float spread) {
        float* a = current.value;
        for (float& x : phase) {
            const float s = 1.41421356f * sine(x);
            l += s * a[1];
            r += s * a[2];
            x += a[0];
            if (x >= 1) x -= 1;
            a += 3;
        }
        if (track) keyed.mix(l, r, a, seed, p.correlation, spread);
        else fixed.mix(l, r, a, seed, p.correlation, spread);
        for (int k = 0; k < Outputs; k++) current.value[k] += delta.value[k];
    }

    void mix(float* left, float* right, int count, const Patch& p, const float* param,
             float rate, float spread, float sustainStart, float sustainEnd) {
        int at = 0;
        gesture.prepare(param, rate);
        const float fall = 1 / (rate * releaseTime(mode, param[Release]));
        while (at < count && alive) {
            if (remaining == 0) update(p, param, rate, sustainStart, sustainEnd);
            const int block = remaining < count - at ? remaining : count - at;
            const float width = 2 * param[Width];
            const float attack = rate * .0007f;

            for (int i = 0; i < block; i++) {
                float l = 0, r = 0;
                sample(l, r, p, spread);
                const float gain = velocity * clip(attackSamples / attack, 0, 1) *
                    releaseLevel(release, param[Taper]) *
                    gesture.amplitude(param[SustainLevel], releasing && mode);
                if (attackSamples < attack) ++attackSamples;
                const float mid = .5f * (l + r), side = .5f * (l - r) * width;
                left[at] += (mid + side) * gain * Note::left;
                right[at] += (mid - side) * gain * Note::right;
                ++at;
                if (releasing) {
                    // Preserve the original single-precision ramp on old
                    // patches. Long releases need a finer clock at 384 kHz.
                    if (!mode || (once && clock >= 1) || param[Release] == .5f) gate = release -= slope;
                    else release = float(gate -= fall);
                    if (release <= 0) { alive = false; break; }
                }
            }
            remaining -= block;
        }
    }
};
} // namespace dsp

} // namespace texel
