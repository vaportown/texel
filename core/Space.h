// SPDX-License-Identifier: MIT
#pragma once
#include "Shape.h"

namespace texel::dsp {

// Maximum-rate storage, with a smaller working set at lower rates. Only
// written samples can be read. Forgetting history takes constant time.
template<int Milliseconds> struct Line {
    float data[384 * Milliseconds + 8];
    int length, head, filled;

    void reset(float rate) {
        length = int(rate * (Milliseconds * .001f)) + 5;
        head = filled = 0;
    }
    float read(int back) const {
        if (back > filled || back < 1) return 0;
        const int k = head - back;
        return data[k < 0 ? k + length : k];
    }
    float linear(float t) const {
        const int n = int(t);
        const float x = read(n);
        return x + (t-n)*(read(n+1)-x);
    }
    float cubic(float t) const {
        const int n = int(t);
        const float w = t-n;
        const float a = read(n-1), b = read(n), c = read(n+1), d = read(n+2);
        // Third-order Lagrange interpolation across the inner interval.
        return b + w*((c-b) - (1-w)*((2-w)*(a-2*b+c) + (1+w)*(b-2*c+d))/6);
    }
    void push(float x) {
        data[head] = quiet(x);
        if (++head == length) head = 0;
        if (filled < length) ++filled;
    }
};

inline void combine(float& l, float& r, float left, float right, float wet) {
    const float dry = 1 - wet*wet;
    l = l*dry + wet*left;
    r = r*dry + wet*right;
}

struct Ensemble {
    Line<29> a, b;
    double slow, fast;
    int tail;

    void reset(float rate) {
        a.reset(rate);
        b.reset(rate);
        slow = fast = 0;
        tail = 0;
    }
    void tick(float& l, float& r, float rate, float mix) {
        if (!mix) { if (tail) reset(rate); return; }
        if (absolute(l) + absolute(r) > 1e-8f) tail = a.length;
        if (!tail) return;
        const float x = sine(float(slow)), y = sine(float(fast));
        const float left = a.cubic((.012f + .0036f*x)*rate) + b.cubic((.023f + .0024f*y)*rate);
        const float right = b.cubic((.012f - .0036f*y)*rate) + a.cubic((.023f - .0024f*x)*rate);
        slow += .271 / rate;
        fast += .433 / rate;
        if (slow >= 1) slow -= 1;
        if (fast >= 1) fast -= 1;
        a.push(l);
        b.push(r);
        combine(l, r, .70710678f*left, .70710678f*right, mix*.75f);
        if (!--tail) reset(rate);
    }
};

inline float delayTime(float x) { return .015f * exp2(6*x); }
inline float roomTime(float x) { return .4f * exp2(5*x); }
inline float damping(float hz, float rate) {
    return 1 - exp2(-9.06472f * clip(hz/rate, 0, .48f));
}

struct Taps {
    Line<960> a, b;
    float left, right, pole, from, to, fade, increment;
    int tail;

    void reset(float rate, float delay) {
        a.reset(rate);
        b.reset(rate);
        left = right = 0;
        tail = 0;
        from = to = delayTime(delay)*rate;
        fade = 1;
        increment = 1 / (.022f*rate);
        pole = damping(7400, rate);
    }
    float tap(const Line<960>& line) const {
        const float next = line.linear(to);
        if (fade == 1) return next;
        const float before = line.linear(from);
        return before + fade*(next-before);
    }
    void tick(float& l, float& r, float rate, float delay, float feedback, float mix) {
        if (!mix) { if (tail) reset(rate, delay); return; }
        // Crossfade fixed taps when Delay changes. Sweeping the playhead
        // instead would change the pitch of every repeat.
        const float target = delayTime(delay)*rate;
        if (!tail) from = to = target;
        if (fade == 1 && absolute(target-to) >= .01f) {
            from = to;
            to = target;
            fade = 0;
        }
        if (!tail && absolute(l)+absolute(r) <= 1e-8f) {
            l *= 1 - mix*mix;
            r *= 1 - mix*mix;
            return;
        }
        const float x = tap(b), y = tap(a);
        fade = clip(fade + increment, 0, 1);
        left = quiet(left + pole*(x-left));
        right = quiet(right + pole*(y-right));
        // Limit the return per second as well as per trip. Long echoes
        // must decay even at maximum feedback.
        const float gain = .875f * feedback * exp2(-.5f * to / rate);
        const float u = l + gain*left, v = r + gain*right;
        a.push(u);
        b.push(v);
        combine(l, r, x, y, mix);
        if (absolute(u)+absolute(v) > 1e-8f) tail = a.length;
        if (!--tail) reset(rate, delay);
    }
};

struct Diffuser {
    Line<17> line;
    int distance;
    void reset(float rate, float seconds) {
        line.reset(rate);
        distance = int(seconds*rate + .5f);
    }
    float tick(float x, float gain) {
        const float y = line.read(distance) - gain*x;
        line.push(x + gain*y);
        return y;
    }
};

struct Hall {
    struct Path {
        Line<76> line;
        float low, length, gain;
        double phase, speed;
    } paths[8];
    Diffuser scatter[8];
    float damp, send;
    int tail, update;

    void reset(float rate) {
        constexpr float delays[8] = {.02973f,.03491f,.0391f,.04341f,.05157f,.05713f,.06271f,.07119f};
        constexpr float early[8] = {.00341f,.00743f,.01111f,.01369f,.00467f,.00653f,.00929f,.01537f};
        for (int i = 0; i < 8; ++i) {
            auto& path = paths[i];
            path.line.reset(rate);
            path.length = delays[i]*rate;
            path.low = 0;
            path.phase = i*.1179;
            path.speed = (.121 + .0197*i) / rate;
            scatter[i].reset(rate, early[i]);
        }
        tail = update = 0;
    }
    void tick(float& l, float& r, float rate, float size, float tone, float mix) {
        if (!mix) { if (tail) reset(rate); return; }
        if (absolute(l)+absolute(r) > 1e-8f) tail = paths[0].line.length;
        if (!tail) {
            l *= 1 - mix*mix;
            r *= 1 - mix*mix;
            return;
        }
        if (!update) {
            const float time = roomTime(size);
            damp = damping(18000*exp2(-5*tone), rate);
            // -60 dB over the selected time before frequency-dependent losses.
            for (auto& path : paths) path.gain = exp2(-9.965784f * path.length / (time*rate));
            send = .68f * root(1 - paths[3].gain*paths[3].gain);
            update = 16;
        }
        --update;
        float x = l, y = r;
        for (int i = 0; i < 4; ++i) {
            const float gain = i%2 ? -.62f : .7f;
            x = scatter[i].tick(x, gain);
            y = scatter[i+4].tick(y, gain);
        }
        float signal[8], a = 0, b = 0;
        for (int i = 0; i < 8; ++i) {
            auto& path = paths[i];
            const float distance = path.length + rate*.00033f*sine(float(path.phase));
            path.phase += path.speed;
            if (path.phase >= 1) path.phase -= 1;
            const float sample = path.line.cubic(distance);
            path.low = quiet(path.low + damp*(sample - path.low));
            signal[i] = path.low * path.gain;
            a += (i & 2) ? -sample : sample;
            b += (i & 4) ? -sample : sample;
        }
        // Orthogonal feedback preserves energy before losses. The input
        // pair and stereo return use four different Hadamard columns.
        for (int stride = 1; stride <= 4; stride *= 2) {
            for (int i = 0; i < 8; i += 2*stride) for (int j = i; j < i+stride; ++j) {
                const float u = signal[j], v = signal[j+stride];
                signal[j] = u+v;
                signal[j+stride] = u-v;
            }
        }
        for (int i = 0; i < 8; ++i) {
            const float value = .35355339f*signal[(i+3)&7] + send*(x + (i%2 ? -y : y));
            paths[i].line.push(value);
            if (absolute(value) > 1e-7f) tail = paths[i].line.length;
        }
        combine(l, r, .35355339f*a, .35355339f*b, mix);
        if (!--tail) reset(rate);
    }
};

struct Ambience {
    Ensemble chorus;
    Taps echo;
    Hall room;

    void reset(const float* p, float rate) {
        chorus.reset(rate);
        echo.reset(rate, p[Delay]);
        room.reset(rate);
    }
    bool active() const { return chorus.tail || echo.tail || room.tail; }
    void tick(float& l, float& r, const float* p, float rate, Controls& mod) {
        chorus.tick(l, r, rate, mod.smooth(p, Chorus));
        echo.tick(l, r, rate, p[Delay], mod.smooth(p, Feedback), mod.smooth(p, Echo));
        room.tick(l, r, rate, mod.smooth(p, Size), mod.smooth(p, Damping), mod.smooth(p, Space));
    }
};
} // namespace texel::dsp
