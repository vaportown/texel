// SPDX-License-Identifier: MIT
#pragma once
#include "Dsp.h"

namespace texel::dsp {

inline float absolute(float x) { return x < 0 ? -x : x; }
inline float quiet(float x) { return absolute(x) < 1e-20f ? 0 : x; }

// The two half-band filters have 63 and 23 taps. Only the even taps
// and the 1/2 center tap are nonzero. Keep one side of the symmetry.
// Equiripple designs for passbands 0..10/48 and 0..6/48 cycles/sample.
inline constexpr float outer[16] = {
    -.000069545264f, .000185341921f, -.000416862417f, .000819165643f,
    -.001468864508f, .002462093379f, -.003917829839f, .005985544554f,
    -.008860928820f, .012821299548f, -.018304729113f, .026102763461f,
    -.037890212823f, .058034434359f, -.102642728659f, .317161058578f
};
inline constexpr float inner[6] = {
    -.000346949741f, .002513182272f, -.010158841435f,
    .030552424750f, -.081982170305f, .309422354459f
};

template<int N> struct Halfband {
    float signal[2*N];
    float apply(float in, const float (&coeff)[N]) {
        for (int i = 2*N-1; i > 0; --i) signal[i] = signal[i-1];
        signal[0] = in;
        float sum = 0;
        for (int i = 0; i < N; ++i) sum += coeff[i] * (signal[i] + signal[2*N-1-i]);
        return sum;
    }
    float center() const { return signal[N-1]; }
};

// Four samples per input. The waveshaper integrates x / sqrt(1+x*x)
// between adjacent samples. Rationalize the difference of square roots
// so both equal and almost equal inputs have a well-defined result.
struct Saturation {
    Halfband<16> in, out;
    Halfband<6> up, down;
    float last, norm;

    float shape(float x) {
        const float d = root(1+x*x);
        const float y = (x + last) / (d + norm);
        last = x;
        norm = d;
        return y;
    }
    float pair(float x) {
        const float a = shape(2 * up.apply(x, inner));
        const float b = shape(up.center());
        return down.apply(b, inner) + .5f * delayInner.applyCenter(a);
    }
    float tick(float x, float boost) {
        const float a = pair(2 * in.apply(x * .25f * boost * boost, outer));
        const float b = pair(in.center());
        return (out.apply(b, outer) + .5f * delayOuter.applyCenter(a)) * (4/boost);
    }
private:
    template<int N> struct Center {
        float history[N];
        float applyCenter(float x) {
            for (int i = N-1; i > 0; --i) history[i] = history[i-1];
            history[0] = x;
            return history[N-1];
        }
    };
    Center<16> delayOuter;
    Center<6> delayInner;
};

struct Lowpass {
    float band, low;
    // Trapezoidal state variable filter. The two integrator states
    // remain continuous as cutoff and resonance are swept.
    float tick(float x, float g, float a) {
        const float v = (band + g*(x - low))*a;
        const float w = low + g*v;
        band = quiet(2*v - band);
        low = quiet(2*w - low);
        return w;
    }
    bool active() const { return absolute(band) + absolute(low) > 1e-7f; }
};

struct Controls {
    float current[Parameters], smoothing, fade;
    double phase;

    void reset(const float* param, float rate) {
        phase = 0;
        for (int i = 0; i < Parameters; ++i) current[i] = param[i];
        smoothing = 1 / (.0015f * rate);
        fade = 1 / (.004f * rate);
    }
    float smooth(const float* param, int id) {
        float& value = current[id];
        const float delta = param[id] - value;
        value = absolute(delta) < .00004f ? param[id] : value + smoothing*delta;
        return value;
    }
    float enable(float mix, bool on) const {
        return clip(mix + (on ? fade : -fade), 0, 1);
    }
};

struct Shaper {
    Lowpass low[2];
    Saturation drive[2];
    float filtered, driven;
    int remaining, drain;
    Controls mod;

    static bool engaged(const float* p) {
        return p[Cutoff] < 1 || p[Resonance] || p[Sweep];
    }
    void reset(const float* p, float rate) {
        mod.reset(p, rate);
        filtered = engaged(p) ? 1 : 0;
        driven = p[Drive] ? 1 : 0;
        remaining = drain = 0;
        for (auto& x : low) x = {};
        for (auto& x : drive) { x = {}; x.norm = 1; }
    }
    bool active() const {
        return remaining || (filtered && (low[0].active() || low[1].active()));
    }
    // active() estimates audible tails. An idle rack may skip render
    // work only when there is no filter history left, even below that
    // threshold. The oversampling filters flush in at most 80 samples.
    bool unsettled() const {
        return drain || low[0].band || low[0].low || low[1].band || low[1].low;
    }
    void tick(float& l, float& r, const float* p, float rate) {
        const float speed = mod.smooth(p, Rate);
        const float wave = sine(float(mod.phase));
        mod.phase += modHz(speed) / rate;
        if (mod.phase >= 1) mod.phase -= 1;
        const bool filterOn = engaged(p);
        if (filtered || filterOn) {
            filtered = mod.enable(filtered, filterOn);
            const float cutoff = mod.smooth(p, Cutoff);
            const float broad = mod.smooth(p, Resonance);
            const float depth = mod.smooth(p, Sweep);
            const float octaves = 10*cutoff - 3*depth*(1+wave);
            const float hz = clip(20*exp2(octaves), 16, .46f*rate);
            const float x = hz/(2*rate);
            const float g = sine(x) / sine(x+.25f);
            const float k = 1.41421356f - 1.35f*broad*broad;
            const float a = 1 / (1 + g*(g+k));
            l += filtered * (low[0].tick(l, g, a) - l);
            r += filtered * (low[1].tick(r, g, a) - r);
            if (!filtered) for (auto& state : low) state = {};
        }
        if (driven || p[Drive]) {
            driven = mod.enable(driven, p[Drive] != 0);
            const float boost = exp2(3*mod.smooth(p, Drive));
            if (absolute(l) + absolute(r) > 1e-8f) remaining = 80;
            else if (remaining) --remaining;
            if (l || r) drain = 80;
            else if (drain) --drain;
            l += driven * (drive[0].tick(l, boost) - l);
            r += driven * (drive[1].tick(r, boost) - r);
            if (!driven) {
                for (auto& x : drive) { x = {}; x.norm = 1; }
                remaining = drain = 0;
            }
        }
        const float gain = 1 - mod.smooth(p, Tremolo)*.5f*(1 + wave);
        const float pan = mod.smooth(p, Autopan)*wave;
        l *= gain * root(clip(1 - pan, 0, 2));
        r *= gain * root(clip(1 + pan, 0, 2));
    }
};
} // namespace texel::dsp
