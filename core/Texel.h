// SPDX-License-Identifier: MIT
#pragma once
#include "Model.h"

namespace texel {
namespace dsp {
inline float clip(float v, float lo, float hi) { return v < lo ? lo : v > hi ? hi : v; }
inline float root(float v) { return __builtin_sqrtf(v); }

// Phase in cycles. Reducing to a quarter wave before the polynomial keeps
// the oscillator and the model independent of host math libraries.
inline float sine(float phase) {
    float x = phase - float(int(phase));
    if (x < -.5f) x += 1;
    if (x > .5f) x -= 1;
    if (x > .25f) x = .5f - x;
    if (x < -.25f) x = -.5f - x;
    x *= 6.28318530718f;
    const float u = x * x;
    return x * (1 + u * (-.16666666667f + u * (.00833333333f +
        u * (-.0001984127f + u * (.00000275573f - u * .0000000250521f)))));
}
inline float exp2(float x) {
    // All call sites stay in [-16, 24].
    const int n = int(x + (x < 0 ? -.5f : .5f));
    const float y = (x - float(n)) * .69314718056f;
    const float z = 1 + y * (1 + y * (.5f + y * (.166666667f +
        y * (.041666667f + y * (.008333333f + y * .001388889f)))));
    return z * (n < 0 ? 1.f / float(1u << -n) : float(1u << n));
}
inline unsigned next(unsigned& v) {
    v ^= v << 13;
    v ^= v >> 17;
    v ^= v << 5;
    return v;
}
inline float white(unsigned& v) {
    return (float(next(v) >> 8) / 8388608.f - 1) * 1.73205081f;
}
inline float protect(float x) {
    if (x >= -.8f && x <= .8f) return x;
    const float a = x < 0 ? -x : x;
    const float y = 1.f - .04f / (a - .6f);
    return x < 0 ? -y : y;
}

struct Filter {
    float gain, a1, a2, tilt;
    void setup(float low, float high, float rate) {
        const float top = clip(high, 0, rate * .47f);
        if (low >= top) { gain = a1 = a2 = 0; return; }
        const float center = root(low * top);
        const float phase = center / rate;
        const float a = sine(phase) * (top - low) / (2 * center);
        // Normalize each band for a white input of unit variance.
        gain = root(a / (1 + a));
        a1 = 2 * sine(phase + .25f) / (1 + a);
        a2 = (a - 1) / (1 + a);
    }
};
struct Resonator {
    float u, v;
    float tick(const Filter& f, float x) {
        const float y = x * f.gain + u;
        u = v + f.a1 * y;
        v = f.a2 * y - x * f.gain;
        return y;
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

// The strongest sustained region can be at either end of a trimmed
// recording. Find the longest interval above 8% of the peak, measuring
// elapsed time on the envelope's squared grid. Scan the middle of that
// body in Note mode. Attack time and silent lead-in stay intact.
struct Sustain {
    float start = .37f, end = .74f;
    void locate(const Patch& p) {
        float peak = 0;
        for (float v : p.envelope) if (v > peak) peak = v;
        int longest = -1;
        for (int i = 0; i < Points;) {
            if (p.envelope[i] < .08f * peak) { ++i; continue; }
            const int a = i * i;
            do { ++i; } while (i < Points && p.envelope[i] >= .08f * peak);
            const int d = (i - 1) * (i - 1) - a;
            if (d > longest) {
                longest = d;
                start = (a + .37f * d) / ((Points - 1) * (Points - 1));
                end = (a + .74f * d) / ((Points - 1) * (Points - 1));
            }
        }
    }
};

struct Voice {
    bool alive = false, releasing = false;
    int key, id, mode, remaining, attackSamples;
    unsigned seed, serial;
    float velocity, clock, age, slope, release, direction;
    float phase[Partials];
    Frame current, target, delta;
    Resonator filters[Bands][2];

    void start(int note, int identifier, float strength, int shape, unsigned random, unsigned order) {
        alive = true;
        releasing = false;
        key = note;
        id = identifier;
        mode = shape;
        velocity = strength;
        serial = order;
        seed = random;
        age = clock = 0;
        release = direction = 1;
        remaining = attackSamples = 0;
        for (float& x : phase) x = float(next(seed) >> 8) / 16777216.f;
        for (auto& pair : filters) for (auto& f : pair) f = {};
    }

    // Advance on a control clock independent of the host buffer size.
    void update(const Patch& p, const float* param, const Filter* bank, float rate, Sustain body) {
        const float stretch = exp2(4 * param[Time] - 2);
        const float length = p.duration * stretch;
        const float progress = clip(clock, 0, 1);
        // Land exactly on the previous target. Repeated floating-point
        // increments can otherwise leave a silent pause at subnormal level.
        if (age != 0) current = target;
        evaluate(p, progress, target);
        const float motion = 2 * param[Motion];
        const float octaves = (param[Tune] - .5f) * 4 + (mode == 2 ? 0.f : (key - p.root) / 12.f);
        const float color = (param[Color] - .5f) * 4;
        const float depth = motion * (mode == 2 ? .22f : .06f);
        const float level = param[Level] <= .7f ? param[Level] / .7f : 1 + (param[Level] - .7f) / .3f;
        float* a = target.value;
        for (int i = 0; i < Partials; i++, a += 3) {
            const float hz = exp2(clip(a[0] + octaves, 0, 22));
            const float slopeHz = clip((a[0] - 9.8f) * .25f, -1, 1);
            const float band = clip((.49f - hz / rate) * 20, 0, 1) * clip((hz - 8) / 15, 0, 1);
            const float shimmer = 1 + depth * sine(i * .382f + age * (.19f + .071f * i));
            const float gain = level * band * exp2(slopeHz * color) * shimmer;
            a[0] = clip(hz / rate, 0, .49f);
            a[1] *= gain;
            a[2] *= gain;
        }
        for (int i = 0; i < Bands; i++, a += 2) {
            const float flutter = 1 + depth * sine(.27f * i + age * (.49f + .17f * i));
            const float gain = level * (2 * param[Noise]) * exp2(color * bank[i].tilt) * flutter;
            a[0] *= gain;
            a[1] *= gain;
        }
        // Follow a short attack more closely than the body. Time automation
        // changes the rate of travel without moving the current position.
        const int samples = int(rate * clip(length * .006f, .0005f, age < .030f ? .001f : .004f));
        remaining = samples;
        for (int i = 0; i < Outputs; i++) {
            if (age == 0) current.value[i] = target.value[i];
            delta.value[i] = (target.value[i] - current.value[i]) / samples;
        }
        const float seconds = samples / rate;
        slope = 1.f / (rate * (mode == 2 ? .096f : .24f));
        age += seconds;
        clock += direction * (seconds / length);
        if (mode == 0) {
            if (clock >= 1) {
                // End in silence even for a hit fitted from a hard cut.
                releasing = true;
                slope = 1.f / samples;
            }
        } else {
            // Notes sustain in the body. A texture traverses the whole
            // learned shape. Keep oscillator phase and noise history intact.
            const float end = mode == 1 ? body.end : 1.f;
            const float start = mode == 1 ? body.start : .025f;
            if (direction > 0 && clock >= end) { clock = end; direction = -1; }
            else if (direction < 0 && clock <= start) { clock = start; direction = 1; }
        }
    }

    void mix(float* left, float* right, int count, const Patch& p, const float* param,
             const Filter* bank, float rate, float spread, Sustain body) {
        int at = 0;
        while (at < count && alive) {
            if (remaining == 0) update(p, param, bank, rate, body);
            const int block = remaining < count - at ? remaining : count - at;
            const float width = 2 * param[Width];
            const float attack = rate * .0007f;

            for (int i = 0; i < block; i++) {
                float l = 0, r = 0;
                float* a = current.value;
                for (float& x : phase) {
                    const float s = 1.41421356f * sine(x);
                    l += s * a[1];
                    r += s * a[2];
                    x += a[0];
                    if (x >= 1) x -= 1;
                    a += 3;
                }
                for (int k = 0; k < Bands; k++, a += 2) {
                    const float t = filters[k][0].tick(bank[k], white(seed));
                    const float u = filters[k][1].tick(bank[k], white(seed));
                    l += t * a[0];
                    r += (p.correlation * t + spread * u) * a[1];
                }
                const float gain = velocity * clip(attackSamples / attack, 0, 1) * release;
                if (attackSamples < attack) ++attackSamples;
                const float mid = .5f * (l + r), side = .5f * (l - r) * width;
                left[at] += (mid + side) * gain;
                right[at] += (mid - side) * gain;
                ++at;
                for (int k = 0; k < Outputs; k++) current.value[k] += delta.value[k];
                if (releasing && (release -= slope) <= 0) { alive = false; break; }
            }
            remaining -= block;
        }
    }
};
} // namespace dsp

class Engine {
    static constexpr int Polyphony = 8;
    Patch patch{};
    dsp::Filter bank[Bands]{};
    dsp::Sustain body;
    dsp::Voice voices[Polyphony]{};
    float rate = 48000, spread = 1;
    unsigned serial = 0;
    bool ready = false;
    void clear() {
        for (auto& voice : voices) voice.alive = false;
        serial = 0;
    }
public:
    void reset(double sampleRate) {
        rate = sampleRate >= 8000 && sampleRate <= 384000 ? float(sampleRate) : 48000;
        constexpr float edges[Bands + 1] = {30, 90, 180, 350, 660, 1200, 2100, 3500, 5500, 8300, 13500};
        for (int i = 0; i < Bands; i++) {
            bank[i].setup(edges[i], edges[i + 1], rate);
            bank[i].tilt = (i - 4.5f) / 4.5f;
        }
        clear();
    }
    void setPatch(const Patch& src) {
        patch = src;
        body.locate(patch);
        spread = dsp::root(1 - patch.correlation * patch.correlation);
        ready = true;
        clear();
    }
    void set(int param, float value) {
        if (param < 0 || param >= Parameters || !(value >= 0 && value <= 1)) return;
        patch.params[param] = param == Mode ? .5f * int(value * 2 + .5f) : value;
    }
    bool active() const {
        for (const auto& v : voices) if (v.alive) return true;
        return false;
    }
    void on(int key, float velocity, int id) {
        if (!ready || key < 0 || key > 127 || !(velocity > 0 && velocity <= 1)) return;
        dsp::Voice* pick = voices;
        for (auto& v : voices) {
            if (!v.alive) { pick = &v; break; }
            if (v.releasing != pick->releasing ? v.releasing : serial - v.serial > serial - pick->serial)
                pick = &v;
        }
        pick->start(key, id, velocity, int(patch.params[Mode] * 2), patch.seed, ++serial);
    }
    void off(int key, int id) {
        for (auto& v : voices) {
            if (v.alive && v.mode && (id >= 0 ? v.id == id : v.key == key)) v.releasing = true;
        }
    }
    void render(float* left, float* right, int count) {
        for (int i = 0; i < count; i++) left[i] = right[i] = 0;
        for (auto& v : voices) {
            if (v.alive) v.mix(left, right, count, patch, patch.params, bank, rate, spread, body);
        }
        for (int i = 0; i < count; i++) {
            left[i] = dsp::protect(left[i]);
            right[i] = dsp::protect(right[i]);
        }
    }
};
} // namespace texel
