// SPDX-License-Identifier: MIT
#pragma once
#include "Motion.h"
#include <cstdint>

namespace texel::plugin {

inline const auto kernel = [] {
    std::array<double, 5122> k{};
    k[0] = 1;
    for (int i = 1; i < 5122; ++i) {
        const double x = .5 * motion::tau * i / 512;
        k[i] = std::sin(x) / x * (.42 + .5 * std::cos(x / 10) + .08 * std::cos(x / 5));
    }
    return k;
}();

struct LayerPlayback {
    const ProgramData::Layer* left;
    const ProgramData::Layer* right;
    double lo, hi, slide, force, position, phase, lowL, lowR, gain;
    bool loop;
    double softness, track;

    void select(const ProgramData& data, int key, double velocity, unsigned repeat) {
        int pitch = -256;
        for (unsigned i = 0; i < data.count; i++) {
            const auto& z = data.layers[i];
            if (z.variant == 0 && std::abs(z.key - key) < std::abs(pitch - key))
                pitch = z.key;
        }
        left = right = nullptr;
        const double raw = std::max(1., velocity * 127);
        const double v = std::abs(raw - std::round(raw)) < 1e-5 ? std::round(raw) : raw;
        for (unsigned i = 0; i < data.count; i++) {
            const auto& z = data.layers[i];
            if (z.key != pitch || unsigned(z.variant) != repeat)
                continue;
            if (!left || z.velocity <= v)
                left = &z;
            right = &z;
            if (z.velocity >= v)
                break;
        }
        if (left == right) {
            lo = std::min(2., v / left->velocity);
            hi = 0;
        } else {
            const double u = std::log(v / left->velocity) / std::log(double(right->velocity) / left->velocity);
            const double t = (v - left->velocity) / (right->velocity - left->velocity);
            const double level = left->level * std::pow(right->level / left->level, u);
            const double f = (data.flags & 1) ? t : double(t > .5);
            const double amp = level / std::sqrt(1 - 2 * f * (1 - f) * (1 - right->correlation));
            lo = (1 - f) * amp / left->level;
            hi = f * amp / right->level;
        }
        position = phase = lowL = lowR = 0;
        gain = 1;
    }
    motion::Stereo at(double f, double speed) const {
        if (speed > 1) {
            const double radius = std::min(64., 10 * speed), step = 512 / speed;
            const int end = std::min(ProgramData::Frames - 1, int(std::floor(f + radius)));
            double l = 0, r = 0, total = 0;
            for (int j = std::max(0, int(std::ceil(f - radius))); j <= end; j++) {
                const double pos = std::abs(j - f) * step;
                const int i = std::min(5120, int(pos));
                const double w = kernel[i] + (pos - i) * (kernel[i + 1] - kernel[i]);
                l += w * (lo * left->pcm.sample(0, j) + hi * right->pcm.sample(0, j));
                r += w * (lo * left->pcm.sample(1, j) + hi * right->pcm.sample(1, j));
                total += w;
            }
            return {l / total, r / total};
        }
        return {lo * left->pcm.at(0, f) + hi * right->pcm.at(0, f),
                lo * left->pcm.at(1, f) + hi * right->pcm.at(1, f)};
    }
    motion::Stereo tick(double rate, const float* p, double key, double bend, double pressure, double wheel,
                        bool releasing) {
        const double smooth = 1 - std::exp(-250 / rate);
        slide += (bend - slide) * smooth;
        force += (pressure - force) * smooth;
        const double speed = wheel * .45 + std::max(0., p[Motion] - .5) * .3;
        const double wave = std::sin(phase);
        phase += motion::tau * 5.3 / rate;
        const double tape = 12 * std::clamp(2. - 4 * p[Time] + track, -2., 2.);
        const double ratio =
            48000 / rate * std::exp2(std::clamp(key - left->key + slide + wave * speed + tape, -48., 48.) / 12);
        const double tone = motion::unit(p[Color] + .35 * force + .35 * (p[Noise] - .5) - .25 * softness);
        const double cutoff =
            std::min(rate * .46, 22000 / std::max(1., ratio)) * std::exp2(std::min(0., (tone - .5) * 8));
        const double low = 1 - std::exp(-motion::tau * cutoff / rate);
        const double high = std::max(0., tone - .5) * 1.5;
        const double mix = tone < .5 ? 1. : 0.;
        auto out = at(position, ratio);
        if (loop && position >= left->end - left->fade) {
            const double u = motion::unit((position - (left->end - left->fade)) / left->fade);
            const double t = u * u * (3 - 2 * u);
            const auto to = at(position - left->jump, ratio);
            out.l += t * (to.l - out.l);
            out.r += t * (to.r - out.r);
            if (position >= left->end)
                position -= left->jump;
        }
        lowL += (out.l - lowL) * low;
        lowR += (out.r - lowR) * low;
        const double level = dsp::releaseLevel(float(gain), p[Taper]) * (1 + .32 * force) *
                             (1 - std::max(0., .5 - p[Motion]) * (.5 - .5 * wave));
        out.l = (out.l + (mix - high) * (lowL - out.l)) * level;
        out.r = (out.r + (mix - high) * (lowR - out.r)) * level;
        if (releasing)
            gain *= std::exp(-7 / (.085 * rate * std::exp2(8 * (p[Release] - .5))));
        position += ratio;
        return out;
    }
};

struct MotionPlayback {
    bool loop;
    double softness, track;
    motion::Random seed;
    motion::Resonator body;
    motion::Angle angle;
    motion::Grains cloud;
    double t, env, breath, hz, pitch, lowL, lowR, prevL, prevR, alpha, rise, fall;
    double target[6], values[6], rootHz;
    unsigned release, frame;
    Engine* dry = nullptr;
    float left[128]{}, right[128]{};

    void update(const ProgramData& d, const float* p, double key, double velocity, double pressure,
                double wheel) {
        const auto* points = d.path;
        const double length = points[d.points - 1].t;
        const double phase = std::fmod(t, length * 2);
        const double seconds = loop ? std::min(phase, length * 2 - phase) : std::min(t, length);
        int i = 0, j = int(d.points) - 1;
        while (j > i + 1) {
            const int k = (i + j) / 2;
            if (seconds < points[k].t)
                j = k;
            else
                i = k;
        }
        const auto a = points[i], b = points[j];
        const double f = (seconds - a.t) / (b.t - a.t);
        target[0] = a.x + f * (b.x - a.x);
        target[1] = motion::unit((a.y + f * (b.y - a.y)) * (.5 + .5 * velocity) + .45 * pressure);
        target[2] = motion::unit(d.knobs[0] + p[Color] - .5 - .25 * softness);
        target[3] = d.knobs[1];
        target[4] = motion::unit(d.knobs[2] * (1 - p[Neural]));
        target[5] = motion::unit(d.knobs[3] + .5 * wheel + p[Noise] - .5);
        hz = motion::hz(std::clamp(key, -27., 133.));
    }
    void on(const ProgramData& d, const float* p, double rate, double key, int midi, double velocity,
            double pressure, double wheel) {
        seed.seed = d.seed;
        release = frame = 0;
        t = env = breath = lowL = lowR = prevL = prevR = 0;
        alpha = 1 - std::exp(-160 / rate);
        rise = 1 - std::exp(-300 / rate);
        fall = 1 - std::exp(-14 / rate);
        rootHz = motion::hz(d.root);
        update(d, p, key, velocity, pressure, wheel);
        std::copy_n(target, 6, values);
        pitch = hz;
        if (dry) {
            dry->reset(rate);
            dry->on(d.kind == ProgramData::Body ? int(std::round(d.excitation.root)) : midi,
                    float(.43 + .56 * values[1]), -1);
            if (d.kind == ProgramData::Body) {
                body = {};
                body.last = values[0];
            } else
                angle.reset();
        } else
            cloud.reset(rate);
    }
    void off(const ProgramData& d, int key, double rate, const float* p) {
        if (d.kind == ProgramData::Phase)
            dry->off(key, -1);
        release = unsigned(
            std::round(rate * (d.kind == ProgramData::Phase ? .82 : 1.6) * std::exp2(4 * (p[Release] - .5))));
    }
    motion::Stereo tick(const ProgramData& d, const float* p, double rate, double key, double velocity,
                        double pressure, double wheel, bool held, int i) {
        if (!(frame & 31))
            update(d, p, key, velocity, pressure, wheel);
        for (int j = 0; j < 6; j++)
            values[j] += (target[j] - values[j]) * alpha;
        const auto [x, y, a, b, mix, mod] = values;
        pitch += (hz - pitch) * alpha;
        env += ((held ? 1 : 0) - env) * (held ? rise : fall);
        const double input = .5 * (double(left[i]) + right[i]);
        motion::Stereo out{};
        if (d.kind == ProgramData::Body) {
            if (!(frame & 31))
                body.tune(rate, pitch, x, a, b, env * y, mod);
            const auto sound = body.tick(rate, input * env, x, env * y, seed.draw() * 2 - 1);
            out = {2.05 * sound.l * mix + .60 * left[i] * env * (1 - mix),
                   2.05 * sound.r * mix + .60 * right[i] * env * (1 - mix)};
        } else if (d.kind == ProgramData::Phase) {
            breath += .004 * (std::abs(input) - breath);
            const double f = std::min(pitch, .4 * rate), ratio = .5 + 6.5 * a;
            const double depth = motion::unit((rate / f - 2) / (6 * ratio));
            const double z = angle.tick(rate, f, ratio, (.07 + 7.8 * x * x) * (.46 + .54 * y) * depth, b * 5,
                                        input, mod * 1.32 * depth);
            const double v = z * (.084 + .34 * breath) * mix * env * (.34 + .66 * y);
            out = {v + .75 * left[i] * (1 - mix), v + .75 * right[i] * (1 - mix)};
        } else
            out = cloud.tick(d, seed, rate, held, !frame, env, x, y, a, b, mix, mod, pitch / rootHz);
        lowL = out.l - prevL + .998 * lowL;
        lowR = out.r - prevR + .998 * lowR;
        prevL = out.l;
        prevR = out.r;
        const double gain =
            .68 * velocity *
            (held ? 1 : dsp::releaseLevel(float(std::min(1., release / (.04 * rate))), p[Taper]));
        ++frame;
        t += std::exp2(2 * p[Motion] - 1 + std::clamp(2. - 4 * p[Time] + track, -2., 2.)) / rate;
        return {gain * std::tanh(1.62 * lowL), gain * std::tanh(1.62 * lowR)};
    }
};

// Construct this object only on the control thread, after decoding the
// entire plan. The mailbox owns it until the audio thread leaves that slot.
// Only the audio thread ever touches voice state or effect histories.
class Performance {
    struct Voice : dsp::Note {
        LayerPlayback layer{};
        MotionPlayback* motion = nullptr;
        motion::Stereo out{};
        unsigned age = 0;
    };
    const ProgramData& data;
    std::unique_ptr<Engine[]> exciters;
    std::unique_ptr<MotionPlayback[]> motionBank;
    Voice voices[12]{};
    unsigned counts[128]{}, serial = 0;
    Patch patch{};
    int count = 0;
    float rate = 48000, wheelValue = 0, bendValue = 0, globalPressure = 0;
    bool damper = false;
    dsp::Shaper shaper{};
    dsp::Ambience ambience{};
    static constexpr int Fade = 1152;
    motion::Stereo tail[Fade]{};
    int head = 0, pending = 0;
    void release(Voice& v, bool endOfPath = false) {
        if (v.releasing || (v.mode == 0 && !endOfPath))
            return;
        v.latched = damper && !endOfPath;
        if (!v.latched) {
            v.releasing = true;
            if (v.motion)
                v.motion->off(data, v.mode == 2 ? int(data.root) : v.key, rate, patch.params);
        }
    }
    void retire(const Voice& v) {
        const int n = std::min(Fade, int(std::ceil(rate * .003)));
        for (int i = 0; i < n; i++) {
            auto& s = tail[(head + i) % n];
            const double k = 1 - double(i) / n;
            s.l += v.out.l * k * k;
            s.r += v.out.r * k * k;
        }
        pending = n;
    }

  public:
    explicit Performance(const ProgramData& program) : data(program) {
        count = data.motion() ? 4 : 12;
        if (data.motion()) {
            motionBank = std::make_unique<MotionPlayback[]>(count);
            if (data.kind != ProgramData::Grains)
                exciters = std::make_unique<Engine[]>(count);
            for (int i = 0; i < count; i++) {
                voices[i].motion = &motionBank[i];
                if (exciters) {
                    exciters[i].setPatch(data.excitation, &data.detail);
                    motionBank[i].dry = &exciters[i];
                }
            }
        }
    }
    void setPatch(const Patch& p, double sampleRate) {
        patch = p;
        reset(sampleRate);
    }
    void reset(double sampleRate) {
        rate = sampleRate >= 8000 && sampleRate <= 384000 ? float(sampleRate) : 48000;
        damper = false;
        serial = 0;
        wheelValue = bendValue = globalPressure = 0;
        for (auto& v : voices)
            v.alive = false;
        for (auto& c : counts)
            c = 0;
        for (auto& t : tail)
            t = {};
        head = pending = 0;
        shaper.reset(patch.params, rate);
        ambience.reset(patch.params, rate);
    }
    void set(int i, float v) {
        if (i >= 0 && i < Parameters && v >= 0 && v <= 1)
            patch.params[i] = v;
    }
    bool active() const {
        if (pending || shaper.active() || ambience.active())
            return true;
        for (const auto& v : voices)
            if (v.alive)
                return true;
        return false;
    }
    void bend(float x, int id = -1) {
        if (!(x >= -48 && x <= 48))
            return;
        if (id < 0)
            bendValue = x;
        else
            for (auto& v : voices)
                if (v.alive && v.id == id)
                    v.tuning = x;
    }
    void pressure(float x, int id = -1, int key = -1) {
        if (!(x >= 0 && x <= 1))
            return;
        if (id < 0 && key < 0)
            globalPressure = x;
        else
            for (auto& v : voices)
                if (v.alive && (id >= 0 ? v.id == id : v.key == key))
                    v.pressure = x;
    }
    void wheel(float x) {
        if (x >= 0 && x <= 1)
            wheelValue = x;
    }
    void pedal(bool down) {
        damper = down;
        if (!down)
            for (auto& v : voices)
                if (v.alive && v.latched)
                    release(v);
    }
    void off(int key, int id) {
        for (auto& v : voices)
            if (v.alive && (id < 0 ? v.key == key : v.id == id))
                release(v);
    }
    void on(int key, float velocity, int id, float tuning = 0) {
        if (key < 0 || key > 127 || !(velocity > 0 && velocity <= 1) || !(tuning >= -48 && tuning <= 48))
            return;
        // Glide only from a note still held by the player. Continue from
        // its current glide pitch when a third finger arrives mid-slide.
        float interval = 0;
        if (patch.params[Glide] && patch.params[Mode] == .5f) {
            const Voice* latest = nullptr;
            for (const auto& prior : voices) {
                if (prior.alive && !prior.releasing && !prior.latched && prior.mode == 1 &&
                    (!latest || serial - prior.serial < serial - latest->serial))
                    latest = &prior;
            }
            if (latest)
                interval = latest->key - key + float(latest->gesture.slide) * latest->gesture.interval;
        }
        int slot = 0;
        for (int i = 0; i < count; i++) {
            const auto& a = voices[i];
            const auto& b = voices[slot];
            if (!a.alive) {
                slot = i;
                break;
            }
            if (a.priority() < b.priority() ||
                (a.priority() == b.priority() && serial - a.serial > serial - b.serial))
                slot = i;
        }
        auto& v = voices[slot];
        if (v.alive)
            retire(v);
        v.alive = true;
        v.latched = v.releasing = false;
        v.out = {};
        v.key = key;
        v.id = id;
        v.tuning = tuning;
        v.pressure = 0;
        v.age = 0;
        v.mode = int(2 * patch.params[Mode] + .5f);
        v.serial = serial++;
        v.strike(patch, velocity);
        v.gesture.start(patch.params, interval, rate);
        if (v.motion) {
            v.motion->loop = !v.once;
            v.motion->softness = v.softness;
            v.motion->track = v.track;
            const int note = v.mode == 2 ? int(data.root) : key;
            v.motion->on(data, patch.params, rate, note + bendValue + tuning + interval, note, v.velocity,
                         globalPressure, wheelValue);
        } else {
            v.layer.select(data, key, v.velocity, counts[key]++ % data.repeats);
            v.layer.loop = !v.once;
            v.layer.softness = v.softness;
            v.layer.track = v.track;
            v.layer.slide = bendValue + tuning + interval;
            v.layer.force = globalPressure;
        }
    }
    bool render(float* l, float* r, int n) {
        std::fill_n(l, n, 0.f);
        std::fill_n(r, n, 0.f);
        if (!active() && !shaper.unsettled())
            return false;
        const auto* p = patch.params;
        const int fade = std::min(Fade, int(std::ceil(rate * .003)));
        for (int i = 0; i < n && pending; i++) {
            l[i] = float(tail[head].l);
            r[i] = float(tail[head].r);
            tail[head] = {};
            head = (head + 1) % fade;
            pending--;
        }
        for (int j = 0; j < count; j++) {
            auto& v = voices[j];
            if (!v.alive)
                continue;
            v.gesture.prepare(p, rate);
            for (int pos = 0; pos < n && v.alive; pos += 128) {
                const int frames = std::min(128, n - pos);
                auto* m = v.motion;
                if (m && m->dry)
                    m->dry->render(m->left, m->right, frames);
                for (int i = 0; i < frames; i++) {
                    const double delta =
                        double(bendValue) + v.tuning + v.detune + 48 * (p[Tune] - .5) + v.gesture.pitch(p, 0);
                    const double touch = std::max(globalPressure, v.pressure);
                    const double key = v.mode == 2 ? patch.root : v.key;
                    if (m) {
                        if (!v.releasing && v.mode == 0 && m->t >= data.path[data.points - 1].t)
                            release(v, true);
                        v.out =
                            m->tick(data, p, rate, key + delta, v.velocity, touch, wheelValue, !v.releasing, i);
                        if (v.releasing && m->release && !--m->release)
                            v.alive = false;
                    } else {
                        if (v.layer.position >= ProgramData::Frames - 1 || v.layer.gain < .0001) {
                            v.alive = false;
                            break;
                        }
                        v.out = v.layer.tick(rate, p, key, delta, touch, wheelValue, v.releasing);
                    }
                    const double gain = double(v.gesture.amplitude(p[SustainLevel], v.releasing)) *
                                        (p[Level] <= .7f ? p[Level] / .7f : 1 + (p[Level] - .7f) / .3f);
                    v.gesture.advance(p, 1 / rate);
                    const double side = (v.out.l - v.out.r) * (p[Width] - .5);
                    v.out.l = (v.out.l + side) * gain * v.left;
                    v.out.r = (v.out.r - side) * gain * v.right;
                    l[pos + i] += float(v.out.l);
                    r[pos + i] += float(v.out.r);
                    ++v.age;
                    if (!v.alive)
                        break;
                }
            }
        }
        for (int i = 0; i < n; i++) {
            shaper.tick(l[i], r[i], p, rate);
            ambience.tick(l[i], r[i], p, rate, shaper.mod);
            l[i] = dsp::protect(l[i]);
            r[i] = dsp::protect(r[i]);
        }
        return true;
    }
};

// The immutable bytes outlive all borrowed sample pointers. Serialization
// takes a private copy of the header and never reads playback state.
struct Prepared {
    ProgramData data;
    std::unique_ptr<Performance> player;
    bool load(std::vector<unsigned char> bytes, Patch& patch) {
        data.bytes = std::move(bytes);
        if (!data.parse(patch))
            return false;
        player = std::make_unique<Performance>(data);
        return true;
    }
    std::vector<unsigned char> save(const Patch& patch) const {
        auto bytes = data.bytes;
        auto* dst = bytes.data() + 112;
        binary::write(dst, patch.params);
        binary::put(bytes.data() + bytes.size() - 4, binary::checksum(bytes.data(), unsigned(bytes.size())));
        return bytes;
    }
};

class HostEngine {
    Engine patch;
    Performance* playing = nullptr;
    double rate = 48000;

  public:
    void reset(double sr) {
        rate = sr;
        if (playing)
            playing->reset(sr);
        else
            patch.reset(sr);
    }
    void setPatch(const Patch& p, const Detail* d, Performance* next) {
        playing = next;
        if (playing)
            playing->setPatch(p, rate);
        else {
            patch.reset(rate);
            patch.setPatch(p, d);
        }
    }
    void bend(float x, int id = -1) {
        if (playing)
            playing->bend(x, id);
        else
            patch.bend(x, id);
    }
    void pressure(float x, int id = -1, int k = -1) {
        if (playing)
            playing->pressure(x, id, k);
        else
            patch.pressure(x, id, k);
    }
    void wheel(float x) {
        if (playing)
            playing->wheel(x);
        else
            patch.wheel(x);
    }
    void pedal(bool x) {
        if (playing)
            playing->pedal(x);
        else
            patch.pedal(x);
    }
    void set(int id, float x) {
        if (playing)
            playing->set(id, x);
        else
            patch.set(id, x);
    }
    void on(int k, float v, int id, float t = 0) {
        if (playing)
            playing->on(k, v, id, t);
        else
            patch.on(k, v, id, t);
    }
    void off(int k, int id) {
        if (playing)
            playing->off(k, id);
        else
            patch.off(k, id);
    }
    bool active() const { return playing ? playing->active() : patch.active(); }
    bool render(float* l, float* r, int n) {
        return playing ? playing->render(l, r, n) : patch.render(l, r, n);
    }
};
} // namespace texel::plugin
