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
    // All call sites stay in [-22, 24].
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

inline float modHz(float x) { return .025f * exp2(10*x); }
inline float onsetTime(float x) { return 12*x*x*x; }
inline float glideTime(float x) { return 2*x*x; }
inline float releaseTime(int mode, float x) {
    return (mode == 2 ? .096f : .24f) * exp2(12*x - 6);
}

// Power-law response v^(4*s*s) at note-on. The center keeps a linear
// velocity response. Compute log2 from the binary exponent and the
// atanh series, with |z| <= 1/3. Avoid libm imports in the worklet.
inline float strikeLevel(float v, float s) {
    if (s == .5f || v == 1) return v;
    if (!s) return 1;
    int offset = 127;
    if (v < 0x1p-126f) { v *= 0x1p24f; offset += 24; }
    const unsigned bits = binary::bits(v);
    const float x = float(bits & 0x7fffff) * 0x1p-23f;
    const float z = x / (2+x), u = z*z;
    const float power = float(int(bits >> 23) - offset) + 2.88539008f*z*
        (1 + u*(1.f/3 + u*(1.f/5 + u*(1.f/7 + u*(1.f/9 + u/11)))));
    const float value = power * (4*s*s);
    if (value < -120) return 0;
    const float a = exp2(value * .125f), b = a*a, c = b*b;
    return clip(c*c, 0, 1);
}

inline float releaseLevel(float v, float curve) {
    return curve ? v * (1-curve + curve*v*v*v) : v;
}

// Per-key clocks are independent of the source clock. Stretching a note
// cannot change the length of its attack or the speed of its vibrato.
struct Gesture {
    double rise, decay, phase, slide, vibratoPhase;
    float sustain, level, interval;
    double riseStep, decayStep;
    float smoothing;

    void start(const float* p, float from, float rate) {
        rise = p[Attack] ? 0 : 1;
        decay = phase = vibratoPhase = 0;
        slide = (from && p[Glide]) ? 1 : 0;
        interval = from;
        level = float(rise);
        sustain = p[SustainLevel];
        smoothing = 1 / (.002f * rate);
    }
    float pitch(const float* p, float wheel) const {
        return float(slide)*interval + 2*p[Vibrato]*p[Vibrato]*sine(float(phase)) +
            wheel*.5f*sine(float(vibratoPhase));
    }
    void advance(const float* p, float seconds) {
        phase += double(modHz(p[Rate])) * seconds;
        phase -= int(phase);
        vibratoPhase += 5.4 * seconds;
        vibratoPhase -= int(vibratoPhase);
        if (slide) {
            slide = p[Glide] > .000001f ? slide - seconds/glideTime(p[Glide]) : 0;
            if (slide < 0) slide = 0;
        }
    }
    void prepare(const float* p, float rate) {
        riseStep = p[Attack] > .000001f ? 1 / (rate * double(onsetTime(p[Attack]))) : 1;
        decayStep = 1 / (rate * double(.004f + onsetTime(p[Decay])));
    }
    float amplitude(float target, bool released) {
        // Stop advancing the gate envelope on key-up. The release starts
        // from this sample's level, even if the attack was interrupted.
        if (released) return level;
        if (sustain != target) {
            const float difference = target - sustain;
            sustain = (difference < .00001f && difference > -.00001f) ?
                target : sustain + smoothing * difference;
        }
        if (rise < 1) {
            rise += riseStep;
            const float x = clip(float(rise), 0, 1);
            level = x*x*(3 - 2*x);
        } else if (decay < 1) {
            decay += decayStep;
            const float x = clip(float(1-decay), 0, 1);
            level = sustain + (1 - sustain)*x*x;
        } else level = sustain;
        return level;
    }
};

struct Expression {
    float bend, pressure, wheel;
};

struct Note {
    bool alive = false, releasing = false, latched = false;
    bool once;
    int key, id, mode;
    unsigned serial;
    float velocity, softness, detune, track, left, right;
    Gesture gesture;
    Expression global;
    float tuning, pressure;

    // Capture the key response at the start of a voice. Changing the
    // response while a chord rings affects only subsequent strikes.
    void strike(const Patch& p, float strength) {
        const auto* a = p.params;
        velocity = strikeLevel(strength, a[Sensitivity]);
        softness = 2 * (1-strength) * a[Touch];
        once = mode == 0 || a[Loop] == 0;
        track = mode == 2 ? 0 : (key-p.root) * a[KeyTime] / 12;
        const float pan = clip((key-p.root) / 24, -1, 1) * a[KeyPan];
        left = 1 - clip(pan, 0, 1);
        right = 1 + clip(pan, -1, 0);
        unsigned state = p.seed ^ (serial * 0x9e3779b9u);
        detune = (float(next(state) >> 8) / 8388608.f - 1) * .25f * a[Drift];
    }
    float stretch(const float* p) const { return exp2(clip(4*p[Time]-2-track, -2, 2)); }
    // A tone follows the key even when a texture's formants stay fixed.
    // At full key speed, a key one octave up also doubles the frequency
    // of each noise band. Capture the coefficients once per key press.
    float filterRate(float rate) const { return rate / exp2(clip(track, -2, 2)); }
    float intensity() const { return clip(global.pressure + pressure, 0, 1); }
    float color(const float* p) const { return (p[Color] - .5f) * 4 + .45f*intensity() - softness; }
    int priority() const { return releasing ? 0 : latched ? 1 : 2; }
};
} // namespace dsp
} // namespace texel
