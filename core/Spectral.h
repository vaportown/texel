// SPDX-License-Identifier: MIT
#pragma once
#include "Neural.h"

namespace texel::dsp {

inline float lerp(float a, float b, float f) { return a + (b - a) * f; }
// Signed phase difference, in cycles. Inputs are bounded by the longest
// segment (30 seconds) and the highest encodable frequency.
inline double wrap(double x) { return x - int(x + (x < 0 ? -.5 : .5)); }
inline float amplitude(unsigned char a) {
    const float v = float(a) / 255;
    return v * v;
}

struct Segment {
    const unsigned char* a;
    const unsigned char* b;
    double f;
};

template<int Stride> struct Curve {
    int n;
    const unsigned char* points;

    void read(const unsigned char*& src) {
        if constexpr (Stride == HarmonicStride) n = int(harmonicCount(small(src)));
        else n = int(small(src));
        points = src + (Stride == HarmonicStride ? 3 : 2);
        src = points + Stride * n;
    }

    // Use a cursor per voice. Long skips take logarithmic time, even on
    // dense curves at the lowest host rate and fastest Time setting.
    Segment locate(double t, int& cursor) const {
        if (t < small(points + Stride * cursor) || t > small(points + Stride * (cursor + 1))) {
            int lo = 0, hi = n - 1;
            while (lo + 1 < hi) {
                const int mid = (lo + hi) >> 1;
                if (t < small(points + Stride * mid)) hi = mid;
                else lo = mid;
            }
            cursor = lo;
        }
        const auto* p = points + Stride * cursor;
        return {p, p + Stride, (t - small(p)) / (small(p + Stride) - small(p))};
    }
};

// The strongest sustained region can be at either end of a trimmed
// recording. Find the longest interval above 8% of the peak, measuring
// elapsed time on the envelope's squared grid. Scan the middle of that
// body in Note mode. Attack time and silent lead-in stay intact.
struct Sustain {
    float start = 0, end = 0;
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

    // A compact envelope can miss a short body near the end of a patch.
    // In a detailed state, find the crossings on its own time grid.
    void locate(const Curve<6>& curve) {
        auto level = [](const unsigned char* p) { return small(p + 2) + small(p + 4); };
        const auto* p = curve.points;
        unsigned peak = 0;
        for (int i = 0; i < curve.n; ++i) {
            const unsigned value = level(p + 6*i);
            if (value > peak) peak = value;
        }
        const float threshold = .08f * peak;
        float longest = -1, begin = 0;
        for (int i = 1; i < curve.n; ++i, p += 6) {
            const float x = float(small(p)), y = float(small(p+6));
            const float a = float(level(p)), b = float(level(p+6));
            if (a < threshold && b >= threshold) begin = lerp(x,y,(threshold-a)/(b-a));
            const bool falling = a >= threshold && b < threshold;
            if (falling || (i+1 == curve.n && b >= threshold)) {
                const float stop = falling ? lerp(x,y,(threshold-a)/(b-a)) : y;
                const float length = stop - begin;
                if (length > longest) {
                    longest = length;
                    start = (begin + .37f * length) / 65535;
                    end = (begin + .74f * length) / 65535;
                }
            }
        }
    }
};

struct Partial {
    float hz, left, right, phase, offset;

    static unsigned triple(const unsigned char* p) { return small(p) | (unsigned(p[2]) << 16); }
    static float gain(unsigned n) {
        const float v = float(n & 4095) / 4095;
        return v * v;
    }
    static Partial harmonic(Segment s, float hz) {
        const unsigned ga = triple(s.a + 2), gb = triple(s.b + 2);
        const unsigned pa = triple(s.a + 5), pb = triple(s.b + 5);
        const double a = (pa & 4095) / 4096., b = (pa >> 12) / 4096.;
        return {hz, lerp(gain(ga), gain(gb), float(s.f)),
                lerp(gain(ga >> 12), gain(gb >> 12), float(s.f)),
                float(a + s.f * wrap((pb & 4095) / 4096. - a)),
                float(b + s.f * wrap((pb >> 12) / 4096. - b))};
    }
    static Partial at(Segment s, float duration) {
        const auto* a = s.a;
        const auto* b = s.b;
        const double x = s.f;
        const double start = 16 + triple(a + 2) / 512.;
        const double end = 16 + triple(b + 2) / 512.;
        const unsigned ga = triple(a + 5), gb = triple(b + 5);
        const unsigned pa = triple(a + 8), pb = triple(b + 8);
        const double left = (pa & 4095) / 4096., right = (pa >> 12) / 4096.;
        const double seconds = (small(b) - small(a)) * double(duration) / 65535;
        const double turns = seconds * .5 * (start + end);
        // Choose the nearest whole number of cycles to the integral of
        // the endpoint frequencies. A cubic phase meets both endpoint
        // phases and has the measured instantaneous frequency at each.
        const double correction = wrap((pb & 4095) / 4096. - left - turns);
        const double phase = left + seconds * x * (start + .5 * (end - start) * x)
            + correction * x * x * (3 - 2 * x);
        return {float(start + x * (end - start)), lerp(gain(ga), gain(gb), float(x)),
                lerp(gain(ga >> 12), gain(gb >> 12), float(x)), float(wrap(phase)),
                float(right + x * wrap((pb >> 12) / 4096. - right))};
    }
};

struct Diffuse {
    float left, right, correlation;
    static Diffuse at(Segment s) {
        const auto* a = s.a;
        const auto* b = s.b;
        auto correlation = [](int x) { return float(x - 128) / (x < 128 ? 128 : 127); };
        return {lerp(amplitude(a[2]), amplitude(b[2]), s.f),
                lerp(amplitude(a[3]), amplitude(b[3]), s.f),
                lerp(correlation(a[4]), correlation(b[4]), s.f)};
    }
};

// Cascade two identical bandpasses. The integral of their squared response
// to unit-variance white noise is g * (1 + g) / 2. Use double precision for
// the two poles, especially for 20 Hz at a 384 kHz host rate.
struct Bandpass {
    double g, a1, a2;
    float gain, tilt;
    void setup(float low, float high, float rate) {
        high = clip(high, 0, .485f * rate);
        if (high <= low) { g = a1 = a2 = gain = 0; return; }
        const float half = (high - low) / (2 * rate);
        const double k = sine(half) / sine(.25f + half);
        const double u = sine((low + high) / (4 * rate)), v = sine(half / 2);
        const double center = (1 - 2 * u * u) / (1 - 2 * v * v);
        g = k / (1 + k);
        a1 = 2 * center / (1 + k);
        a2 = (k - 1) / (k + 1);
        gain = 1 / root(float(g * (1 + g) / 2));
    }
};

struct Cascaded {
    double u[2], v[2];
    float tick(const Bandpass& f, float input) {
        double x = input;
        for (int i = 0; i < 2; ++i) {
            const double t = x * f.g;
            x = t + u[i];
            u[i] = v[i] + f.a1 * x;
            v[i] = f.a2 * x - t;
        }
        return float(x);
    }
};

// The low 48 bits hold a cycle. Unsigned addition wraps naturally
// and preserves small pitch ramps even at the highest host rate.
using Phase = unsigned long long;
inline Phase cycles(double x) { return Phase(static_cast<long long>(x * 0x1p48)); }

// Linear interpolation on 2048 intervals keeps error below two parts per million.
struct Wave {
    static constexpr int Size = 2048;
    float data[Size + 1];
    void setup() {
        if (data[0]) return;
        for (int i = 0; i <= Size; ++i) data[i] = sine(.25f + float(i) / Size);
    }
    float at(Phase phase) const {
        const unsigned top = unsigned(phase >> 16);
        const unsigned k = top >> 21;
        return lerp(data[k], data[k+1], float(top & 0x1fffff) * 0x1p-21f);
    }
};

// Short isolated gestures can lie entirely between two regular control
// frames. Mark their boundaries and peaks once, then share the schedule
// across voices. The transport itself always advances in whole samples.
struct Cues {
    unsigned mask[2048];
    bool any;
    void clear() {
        if (any) for (auto& bits : mask) bits = 0;
        any = false;
    }
    void mark(const unsigned char* p) {
        const unsigned k = small(p);
        mask[k >> 5] |= 1u << (k & 31);
        any = true;
    }
    template<int Stride> void gather(Curve<Stride> curve, float duration) {
        if (curve.n < 3) return;
        const auto* a = curve.points;
        const auto* end = a + curve.n*Stride;
        const unsigned char* start = nullptr;
        const unsigned char* peak = nullptr;
        unsigned top = 0;
        for (auto* p = a; p < end; p += Stride) {
            unsigned level;
            if constexpr (Stride == ToneStride || Stride == HarmonicStride) {
                const unsigned gains = Partial::triple(p + Stride - 6);
                level = (gains & 4095) + (gains >> 12);
            } else level = unsigned(p[2]+p[3]);
            if (level) {
                if (!start) start = p == a ? a : p-Stride;
                if (level > top) { peak = p; top = level; }
                if (p+Stride < end) continue;
            }
            if (!start) continue;
            if ((small(p)-small(start))*duration < .016f*65535) {
                mark(start);
                mark(peak);
                mark(p);
            }
            start = nullptr;
            top = 0;
        }
    }
    void timing(Curve<6> e, float duration) {
        const auto* p = e.points;
        for (int i = 1; i < e.n; ++i, p += 6) {
            if (duration * (small(p+6)-small(p)) <= .0006f*65535) {
                mark(p);
                mark(p+6);
            }
        }
    }
    int between(double a, double b, int direction) const {
        if (!any) return -1;
        const double first = direction > 0 ? a : b;
        const double last = direction > 0 ? b : a;
        if (last < first || first < 0 || last > 65535) return -1;
        const int lo = int(first) + (first > int(first)), hi = int(last);
        if (lo > hi) return -1;
        const int stop = (direction > 0 ? hi : lo) >> 5;
        for (int i = (direction > 0 ? lo : hi) >> 5; ; i += direction) {
            unsigned bits = mask[i];
            if (i == (lo >> 5)) bits &= ~0u << (lo & 31);
            if (i == (hi >> 5)) bits &= ~0u >> (31 - (hi & 31));
            if (bits) return 32*i + (direction > 0 ? __builtin_ctz(bits) : 31 - __builtin_clz(bits));
            if (i == stop) return -1;
        }
    }
};

struct Spectrum {
    Wave wave;
    Cues cues;
    bool active = false;
    Curve<6> envelope;
    Curve<4> transients;
    Curve<ToneStride> tones[PartialLimit];
    Curve<HarmonicStride> overtones[PartialLimit];
    int orders[PartialLimit], carriers[PartialLimit];
    bool continuous[PartialLimit];
    Curve<5> noise[NoiseBands];
    int pitched[PartialLimit], diffuse[NoiseBands];
    int count, bands;
    const unsigned char* ranges;

    void setup(Bandpass* filters, float rate) const {
        for (int j = 0; j < bands; ++j) {
            const int i = diffuse[j];
            const float lo = float(small(ranges + 4*i)), hi = float(small(ranges + 4*i + 2));
            filters[j].setup(lo, hi, rate);
            const float center = (hi + lo) * .5f;
            filters[j].tilt = (center - 900) / (center + 900);
        }
    }
    void bind(const Detail* model, float duration) {
        cues.clear();
        count = bands = 0;
        active = model && model->size;
        if (!active) return;
        const auto* p = model->bytes;
        const int total = int(small(p));
        p += 2;
        envelope.read(p);
        cues.timing(envelope,duration);
        // Indices in the file count empty curves too. Map them to the
        // dense oscillator array used by each voice once per program.
        int slot[PartialLimit]{};
        for (int i = 0; i < total; ++i) {
            slot[i] = count;
            continuous[count] = false;
            orders[i] = int(order(small(p)));
            if (orders[i]) {
                carriers[i] = slot[p[2]];
                continuous[carriers[i]] = true;
                overtones[i].read(p);
                cues.gather(overtones[i],duration);
                pitched[count++] = i;
                continue;
            }
            tones[i].read(p);
            cues.gather(tones[i],duration);
            if (tones[i].n) pitched[count++] = i;
        }
        for (int i = 0; i < NoiseBands; ++i) {
            noise[i].read(p);
            cues.gather(noise[i],duration);
            if (noise[i].n) diffuse[bands++] = i;
        }
        transients.read(p);
        ranges = p;
        wave.setup();
    }
};

struct Ramp {
    float value, end, delta;
    void set(float next, int n, bool first) {
        value = first ? next : end;
        end = next;
        delta = (end - value) / n;
    }
    float tick() {
        const float x = value;
        value += delta;
        return x;
    }
};

struct Oscillator {
    Partial last;
    int cursor;
    Ramp left, right;
    Phase phase, step, acceleration, offset, delta;
    double highest;

    // Anchor each interval to the same fundamental, even when it is
    // muted. Pitch changes affect all orders together. Phase automation
    // is measured in cycles and does not scale with the played note.
    void follow(const Oscillator& base, int order, Partial target, float gain,
                float pitch, int n, bool first) {
        const double shift = wrap(double(target.phase) - last.phase) / n;
        const double upper = base.highest * order + (shift < 0 ? -shift : shift);
        const float limit = clip(float((.49 - upper) * 25), 0, 1)
            * clip((target.hz * pitch - 8) / 10, 0, 1);
        // A sudden jump out of band fades the previous pitch to zero.
        if (upper < .49 || first) {
            phase = base.phase * order + cycles(last.phase);
            step = base.step * order + cycles(shift);
            acceleration = base.acceleration * order;
        } else acceleration = 0;
        left.set(target.left * gain * limit, n, first);
        right.set(target.right * gain * limit, n, first);
        offset = cycles(last.offset);
        delta = cycles(wrap(double(target.offset) - last.offset) / n);
        last = target;
    }
    void advance(Partial target, float gain, float ratio, float rate, int n, double seconds,
                 int direction, bool first, double correction, bool continuous) {
        const bool start = first || (!continuous && last.left == 0 && last.right == 0);
        // A new partial starts on an integral audio sample, which may
        // be a fraction of a frame away from the encoded phase point.
        if (start) phase = cycles(last.phase + last.hz*correction);
        // The source clock measures phase changes. The playback clock
        // supplies pitch, even when the envelope runs in reverse. A
        // low-frequency band can briefly cross zero at a transient.
        // Allow signed corrections so the rest of the note stays in phase.
        const double average = .5 * (double(last.hz) + target.hz);
        const float move = start ? 0 : wrap(target.offset - last.offset);
        // Track the stronger side. Subtract its stereo motion after
        // transposition so the quieter channel cannot steer the pitch.
        const double drift = target.right + last.right > target.left + last.left ? move : 0;
        const double error = wrap(direction * (double(target.phase)-last.phase + drift) - average * seconds);
        const double limitHz = 3.0 * average;
        const double deltaHz = seconds > 0 ? error / seconds : 0;
        const double change = deltaHz < -limitHz ? -limitHz : deltaHz > limitHz ? limitHz : deltaHz;
        const double speed = double(ratio) / rate;
        const double raw = (average + change) * speed - drift / n;
        const double hz = raw < -.49 ? -.49 : raw < .49 ? raw : .49;
        const double magnitude = hz > 0 ? hz : -hz;
        const double range = 2 * (.49 - magnitude) < magnitude ? 2 * (.49 - magnitude) : magnitude;
        const double span = (target.hz - last.hz) * speed;
        const double slope = (span < -range ? -range : span > range ? range : span) / n;
        highest = magnitude + .5 * (n - 1) * (slope < 0 ? -slope : slope);
        acceleration = cycles(slope);
        step = cycles(hz - slope * (.5 * (n - 1)));
        const float limit = clip(float((.49 - magnitude) * 25), 0, 1) * clip(float((average * ratio - 8) / 10), 0, 1);
        left.set(target.left * gain * limit, n, first);
        right.set(target.right * gain * limit, n, first);
        offset = cycles(target.offset - move);
        delta = cycles(double(move) / n);
        last = target;
    }
    void add(float& l, float& r, const Wave& wave) {
        l += wave.at(phase) * left.tick();
        r += wave.at(phase + offset) * right.tick();
        phase += step;
        offset += delta;
        step += acceleration;
    }
};

struct Hiss {
    Cascaded a, b;
    Ramp left, common, side;
    int cursor;
    void advance(Diffuse target, float gain, int n, bool first) {
        left.set(target.left * gain, n, first);
        common.set(target.right * gain * target.correlation, n, first);
        side.set(target.right * gain * root(clip(1 - target.correlation * target.correlation, 0, 1)), n, first);
    }
    void add(float& l, float& r, const Bandpass& band, unsigned& seed) {
        const float x = a.tick(band, white(seed)), y = b.tick(band, white(seed));
        l += x * left.tick();
        r += x * common.tick() + y * side.tick();
    }
};

struct SpectralVoice {
    Oscillator oscillators[PartialLimit];
    Hiss filters[NoiseBands];
    Bandpass response[NoiseBands];
    Ramp width, direct, network;
    unsigned seed;
    double clock, age, increment, next, anchor;
    int remaining, cursor, contact, direction, untilEnd;
    double release;
    int debt;
    float onset;
    bool first, ending;

    void start(unsigned random, unsigned serial, const Spectrum& bank, float filterRate) {
        *this = {};
        bank.setup(response, filterRate);
        // Overlapping keys must not sum identical noise streams. Resetting
        // the instrument also resets the order, so a render is repeatable.
        seed = random ^ (0x9e3779b9u * (serial - 1));
        if (!seed) seed = 1;
        direction = 1;
        release = 1;
        first = true;
    }

    void aim(Voice& note, const Patch& p, const Spectrum& bank, float rate,
             double at, int n, double seconds, double alignment = 0) {
        Partial partial[PartialLimit];
        Diffuse hiss[NoiseBands];
        float power = 0;
        for (int j = 0; j < bank.count; ++j) {
            const int i = bank.pitched[j];
            auto& v = partial[j];
            auto& pos = oscillators[j].cursor;
            if (bank.orders[i])
                v = Partial::harmonic(bank.overtones[i].locate(at, pos),
                                      partial[bank.carriers[i]].hz * bank.orders[i]);
            else v = Partial::at(bank.tones[i].locate(at, pos), p.duration);
            power += v.left * v.left + v.right * v.right;
        }
        for (int j = 0; j < bank.bands; ++j) {
            const int i = bank.diffuse[j];
            auto& v = hiss[j];
            v = Diffuse::at(bank.noise[i].locate(at, filters[j].cursor));
            power += v.left * v.left + v.right * v.right;
        }
        const auto* a = p.params;
        const float level = (1 + .35f*note.intensity()) *
            (a[Level] <= .7f ? a[Level] / .7f : 1 + (a[Level] - .7f) / .3f);
        const float norm = level * root(2 / (power + 1e-7f));
        const float octaves = note.octaves(p);
        const float pitch = exp2(clip(octaves, -22, 22));
        // Share pitch, control times, and gate between the learned layers.
        // A silent network can sleep until a continuous crossfade begins.
        const float blend = a[Neural];
        const bool waking = !network.end && !network.value;
        direct.set(blend == 0 ? 1 : sine(.25f*(1-blend)), n, first);
        network.set(blend == 1 ? 1 : sine(.25f*blend), n, first);
        if (network.end || network.value) {
            if (waking && !first) note.clearNoise();
            note.project(p, a, rate, float(at / 65535), float(age),
                         octaves, n, first || waking);
        }
        const float tilt = note.color(a);
        const float motion = 2 * a[Motion];
        const float depth = motion * (note.mode == 2 ? .08f : .023f);
        for (int j = 0; j < bank.count; ++j) {
            auto& v = oscillators[j];
            auto t = partial[j];
            if (first) v.last = t;
            const float slope = clip((t.hz - 900) / (t.hz + 900), -1, 1);
            const float wave = sine(j * .38197f + float(age) * (.19f + .041f * (j % 13)));
            const float shimmer = 1 + depth * wave;
            const float drift = 1 + clip(motion - 1, 0, 1) * .006f * wave;
            const float gain = 1.41421356f * norm * exp2(tilt * slope) * shimmer;
            const int index = bank.pitched[j], order = bank.orders[index];
            if (order) v.follow(oscillators[bank.carriers[index]], order, t, gain, pitch, n, first);
            else v.advance(t, gain, pitch * drift, rate, n, seconds, direction, first, alignment,
                           bank.continuous[j]);
        }
        for (int j = 0; j < bank.bands; ++j) {
            const int i = bank.diffuse[j];
            const float wave = sine(.27f * i + float(age) * (.49f + .097f * i));
            const float gain = norm * 2 * a[Noise] * exp2(tilt * response[j].tilt) * (1 + depth * wave);
            filters[j].advance(hiss[j], gain * response[j].gain, n, first);
        }
        width.set(2 * a[Width], n, first);
        first = false;
    }

    void mix(float* left, float* right, int frames, Voice& note, const Patch& p,
             const Spectrum& bank, float rate, float sustainStart, float sustainEnd, float spread) {
        const bool sustain = !note.once && note.mode == 1;
        const double lo = (sustain ? sustainStart : .025) * 65535;
        const double hi = (sustain ? sustainEnd : 1) * 65535;
        const float fall = 1 / (rate * releaseTime(note.mode, p.params[Release]));
        note.gesture.prepare(p.params, rate);
        const float attack = 1 / (rate * .00025f);
        if (first) aim(note, p, bank, rate, 0, 1, 0);
        // Keep a single oscillator hot across adjacent samples. End
        // at the next control point or host boundary so no samples are
        // rendered ahead of automation, note events, or voice stealing.
        static constexpr int Tile = 16;
        float bufferL[Tile], bufferR[Tile];
        int pos = 0, filled = 0;
        for (int i = 0; i < frames && note.alive; ++i) {
            if (!remaining) {
                if (ending) { note.alive = false; break; }
                if (direction > 0 && clock >= hi) direction = -1;
                else if (direction < 0 && clock <= lo) direction = 1;
                const double speed = 65535 / (double(rate) * p.duration * note.stretch(p.params));
                int n = int(rate * (age < .025 ? .0005 : .002));
                // Permit a few consecutive one-sample changes at a contact.
                // Enforce a minimum average interval on a dense run.
                const bool complex = bank.count + bank.bands > 12 || p.params[Neural] || network.end;
                const int interval = 1 + int((complex ? .00035f : .00012f)*rate);
                const double boundary = direction > 0 ? hi : lo;
                const double distance = (boundary - clock) * direction;
                untilEnd = int(distance / speed + .5);
                if (sustain && hi-lo < interval*speed && clock >= lo) {
                    // A microscopic sustain holds its midpoint. Reversing
                    // every sample would spend the entire block in aim().
                    next = .5*(hi+lo);
                } else if (n >= untilEnd) {
                    n = untilEnd > 0 ? untilEnd : 1;
                    next = boundary;
                    ending = note.once;
                } else next = clock + n * speed * direction;
                double target = next;
                if (bank.cues.any && n > 1) {
                    const int minStep = debt >= 3*interval ? interval : 1;
                    double after = clock + direction*speed*(minStep-.5);
                    if (direction*(after-anchor) <= 0) after = anchor+direction;
                    const int cue = bank.cues.between(after,next-direction*speed*.5,direction);
                    if (cue >= 0) {
                        int samples = int(direction*(cue-clock)/speed + .5);
                        // When a silence and the following peak round to
                        // one sample, put the silence one sample earlier.
                        if (samples > minStep && bank.cues.between(cue + direction,
                                clock + (samples+.5)*direction*speed, direction) >= 0)
                            --samples;
                        if (samples >= minStep && samples < n) {
                            n = samples;
                            next = clock + n*speed*direction;
                            target = cue;
                            ending = false;
                        }
                    }
                }
                debt += interval - n;
                if (debt < 0) debt = 0;
                if (debt > 4*interval) debt = 4*interval;
                increment = (next - clock) / n;
                remaining = n;
                const double seconds = direction * (target - anchor) * p.duration / 65535;
                const double alignment = (clock-anchor) * p.duration / 65535;
                anchor = target;
                aim(note, p, bank, rate, target, n, seconds, alignment);
                note.gesture.advance(p.params, n / rate);
                age += n / double(rate);
            }
            if (pos == filled) {
                pos = 0;
                filled = remaining < frames-i ? remaining : frames-i;
                if (filled > Tile) filled = Tile;
                for (int j = 0; j < filled; ++j) bufferL[j] = bufferR[j] = 0;
                for (int j = 0; j < bank.count; ++j) {
                    auto& v = oscillators[j];
                    for (int k = 0; k < filled; ++k) v.add(bufferL[k], bufferR[k], bank.wave);
                }
            }
            float l = bufferL[pos], r = bufferR[pos];
            ++pos;
            float nl = 0, nr = 0;
            for (int j = 0; j < bank.bands; ++j) filters[j].add(nl, nr, response[j], seed);
            float burst = 1;
            if (bank.transients.n) {
                const Segment s = bank.transients.locate(float(clock), contact);
                burst = lerp(float(small(s.a + 2)), float(small(s.b + 2)), s.f) / 8192;
            }
            l += nl * burst;
            r += nr * burst;
            const Segment env = bank.envelope.locate(float(clock), cursor);
            l *= lerp(float(small(env.a + 2)), float(small(env.b + 2)), env.f) / 65535;
            r *= lerp(float(small(env.a + 4)), float(small(env.b + 4)), env.f) / 65535;
            if (network.value || network.end) {
                float a = 0, b = 0;
                note.sample(a, b, p, spread);
                const float x = direct.tick(), y = network.tick();
                l = l*x + a*y;
                r = r*x + b*y;
            }
            const float mid = .5f * (l + r), side = .5f * (l - r) * width.tick();
            // The final control interval can be just one sample. Start the
            // fade before that interval when a hit ends on a hard cut.
            const float tail = note.once ? clip((--untilEnd) * attack, 0, 1) : 1;
            const float gain = note.velocity * onset * releaseLevel(float(release), p.params[Taper]) * tail *
                note.gesture.amplitude(p.params[SustainLevel], note.releasing);
            left[i] += (mid + side) * gain * note.left;
            right[i] += (mid - side) * gain * note.right;
            onset = clip(onset + attack, 0, 1);
            if (note.releasing && (release -= fall) <= 0) note.alive = false;
            clock = --remaining ? clock + increment : next;
            if (!remaining && ending) note.alive = false;
        }
    }
};
} // namespace texel::dsp
