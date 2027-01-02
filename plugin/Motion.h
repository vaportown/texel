// SPDX-License-Identifier: MIT
#pragma once
#include "Program.h"

namespace texel::plugin::motion {
constexpr double tau = 6.2831853071795864769;
inline double unit(double x) {
    return std::clamp(x, 0., 1.);
}
inline double hz(double key) {
    return 440 * std::exp2((key - 69) / 12);
}
struct Stereo {
    double l, r;
};
struct Random {
    unsigned seed;
    double draw() {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        return seed / 4294967296.;
    }
};

// Each bridge is an orthogonal rotation between two damped modes.
// Varying the coupling cannot add energy to the feedback path.
struct Resonator {
    double x[24]{}, y[24]{}, c[24]{}, s[24]{}, w[24]{};
    double clack{}, scuff{}, travel{}, last{}, drag{}, prev{}, hp{}, link{}, own{};

    void tune(double rate, double f, double point, double hardness, double ring, double touch, double bridge) {
        constexpr double woods[] = {1, 1.54, 2.04, 2.78, 3.13, 4.23, 5.38, 6.81, 8.7, 10.02, 12, 15.2};
        constexpr double steels[] = {1,     1.009, 1.483, 2.011, 2.337, 2.351,
                                     3.267, 4.18,  5.696, 6.724, 9.01,  12.152};
        constexpr double shell[] = {1,     1.29,  1.766, 2.48, 3.19,  3.942,
                                    4.866, 5.837, 7.699, 8.68, 11.82, 14.137};
        const double q = tau * (.15 + 9.6 * bridge * bridge) / rate;
        link = std::sin(q);
        own = std::cos(q);
        for (int j = 0; j < 24; j++) {
            const int k = j % 12;
            const bool other = j >= 12;
            const double pitch =
                other ? (141 + 38 * hardness) * shell[k] : f * (woods[k] + hardness * (steels[k] - woods[k]));
            const double decay = (other ? .76 : 1) * (.065 + ring * ring * (.62 + 4.4 * hardness)) /
                                 (1 + .07 * k + .008 * k * k + .35 * touch);
            const double r = std::exp(-6.907755 / (decay * rate)), t = tau * std::min(.45, pitch / rate);
            c[j] = r * std::cos(t);
            s[j] = r * std::sin(t);
            const double excited = std::sin(.5 * tau * (k + 1) * (.062 + .75 * point));
            w[j] = (other ? .14 : 1) * excited * (.45 + hardness * k * .1) / (1 + .16 * k) *
                   unit((.45 - pitch / rate) * 40);
        }
    }
    Stereo tick(double rate, double signal, double point, double touch, double white) {
        const double distance = std::abs(point - last) * rate;
        last = point;
        drag += 48 / rate * (unit(distance * .32) - drag);
        scuff += .15 * (white - scuff);
        travel += drag * 900 * (.1 + .8 * point) / rate;
        if (travel >= 1) {
            travel -= 1;
            clack = (.2 + .8 * white) * drag;
        }
        clack *= .91;
        hp = signal - prev + .96 * hp;
        prev = signal;
        const double push = .018 * hp + touch * (.0065 * scuff * drag + .013 * clack);
        double l = 0, r = 0;
        for (int j = 0; j < 12; j++) {
            const int b = j + 12;
            const double u = c[j] * x[j] - s[j] * y[j] + w[j] * push;
            const double v = s[j] * x[j] + c[j] * y[j];
            const double g = c[b] * x[b] - s[b] * y[b] + w[b] * push;
            const double h = s[b] * x[b] + c[b] * y[b];
            x[j] = u * own - g * link;
            y[j] = v * own - h * link;
            x[b] = g * own + u * link;
            y[b] = h * own + v * link;
            const double pan = j % 2 ? .25 : -.25;
            l += x[j] * (1 - pan) + x[b] * (.68 + pan);
            r += x[j] * (1 + pan) + x[b] * (.68 - pan);
        }
        return {l * .42, r * .42};
    }
};

// Four phase updates per frame and a Blackman-windowed sinc before decimation.
// The filter memory belongs to the individual voice.
struct Angle {
    static constexpr int N = 97;
    int head = 0;
    double taps[N], history[N], ph{}, op{}, last{}, fb{};
    Angle() {
        constexpr double fc = .442 / 4;
        double sum = 0;
        for (int i = 0; i < N; i++) {
            const int t = i - (N - 1) / 2;
            const double a = tau * i / (N - 1);
            const double win = .42 - .5 * std::cos(a) + .08 * std::cos(2 * a);
            taps[i] = (t ? std::sin(tau * fc * t) / (.5 * tau * t) : 2 * fc) * win;
            sum += taps[i];
        }
        for (auto& v : taps)
            v /= sum;
    }
    void reset() {
        head = 0;
        ph = op = last = fb = 0;
        for (auto& v : history)
            v = 0;
    }
    double tick(double rate, double f, double ratio, double index, double bend, double drive, double feedback) {
        const double step = tau * f / (rate * 4);
        for (int k = 1; k <= 4; k++) {
            ph += step;
            op += step * ratio;
            if (ph >= tau)
                ph -= tau;
            if (op >= tau)
                op -= tau;
            const double signal = last + (drive - last) * k / 4;
            const double mod = std::sin(op + bend * signal + feedback * fb);
            fb = .5 * (fb + mod);
            if (++head == N)
                head = 0;
            history[head] = std::sin(ph + index * mod + 1.85 * signal);
        }
        last = drive;
        int h = head;
        double y = 0;
        for (int j = 0; j < N; j++) {
            y += history[h] * taps[j];
            if (--h < 0)
                h = N - 1;
        }
        return y;
    }
};

struct Grains {
    struct Grain {
        const ProgramData::Pcm* src;
        double at, step, age, inv, l, r;
    };
    Grain pool[48];
    dsp::Line<100> room[3];
    int delay[3], dryBand{};
    double wait{}, dry{}, lowL{}, lowR{};
    void reset(double rate) {
        wait = dry = lowL = lowR = 0;
        const double seconds[] = {.0517, .0731, .0913};
        for (int i = 0; i < 3; i++) {
            room[i].reset(float(rate));
            delay[i] = int(std::round(seconds[i] * rate));
        }
        for (auto& g : pool)
            g.age = 2;
    }
    static int band(double x) { return std::clamp(int(std::ceil(std::log2(x) - .04)), 0, 4); }
    void trigger(const ProgramData& p, Random& seed, double rate, double x, double force, double scale,
                 double far, double spread, double pitch) {
        for (auto& g : pool)
            if (g.age >= 1) {
                const int source = seed.draw() < x;
                const double duration = (.035 + .67 * scale * scale) * (.52 + .95 * seed.draw());
                const double ratio =
                    std::clamp(pitch * std::exp2((seed.draw() - .50) * spread * 1.5), .0625, 16.) * 48000 /
                    rate;
                const int octave = band(ratio);
                g.src = &p.grain[source][octave];
                const int length = g.src->frames;
                g.step = ratio / (1 << octave);
                const double span = std::max(1., std::min(duration * rate, (length - 2) / g.step));
                const double pan = .08 + .84 * seed.draw();
                const double gain = (.37 + .68 * seed.draw()) * (1 - .45 * far) *
                                    std::min(1., 1.55 / std::sqrt(.7 + duration * (4 + 40 * force * force)));
                g.at = seed.draw() * std::max(0., length - 2 - span * g.step);
                g.inv = 1 / span;
                g.age = 0;
                g.l = gain * std::sqrt(1 - pan);
                g.r = gain * std::sqrt(pan);
                break;
            }
    }
    Stereo tick(const ProgramData& p, Random& seed, double rate, bool held, bool first, double env, double x,
                double force, double scale, double far, double mix, double spread, double pitch) {
        if (held && --wait <= 0) {
            trigger(p, seed, rate, x, force, scale, far, spread, pitch);
            wait = rate * (.25 - .75 * std::log(1 - seed.draw())) / (4 + 40 * force * force);
        }
        double l = 0, r = 0;
        for (auto& g : pool)
            if (g.age < 1) {
                const double window = .5 - .5 * std::cos(tau * g.age);
                l += g.src->at(0, g.at) * window * g.l;
                r += g.src->at(1, g.at) * window * g.r;
                g.at += g.step;
                g.age += g.inv;
            }
        const double pole = 1 - std::exp(-tau * 12000 * std::exp2(-4 * far) / rate);
        lowL += pole * (l - lowL);
        lowR += pole * (r - lowR);
        const double ratio = std::clamp(pitch, .0625, 16.) * 48000 / rate;
        if (first)
            dryBand = band(ratio);
        const auto& a = p.grain[0][dryBand];
        const auto& b = p.grain[1][dryBand];
        const int overlap = 5760 >> dryBand, length = a.frames - 1, loop = length - overlap;
        auto direct = [&](int side) {
            auto read = [&](double i) { return a.at(side, i) * (1 - x) + b.at(side, i) * x; };
            double result = read(dry);
            if (dry >= loop)
                result += (dry - loop) / overlap * (read(dry - loop) - result);
            return result * env * (1 - mix) * 1.7;
        };
        const double u = room[0].read(delay[0]), v = room[1].read(delay[1]), w = room[2].read(delay[2]);
        const double sum = 2. / 3 * (u + v + w), ring = .58 + .13 * far, level = .29 + .55 * far;
        const Stereo result{direct(0) + (lowL * 2.6 + level * (u + w)) * mix,
                            direct(1) + (lowR * 2.6 + level * (v + w)) * mix};
        room[0].push(float(lowL + ring * (u - sum)));
        room[1].push(float(lowR + ring * (v - sum)));
        room[2].push(float((lowL + lowR) * .5 + ring * (w - sum)));
        dry += ratio / (1 << dryBand);
        if (dry >= length)
            dry -= loop;
        return result;
    }
};
} // namespace texel::plugin::motion
