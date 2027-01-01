// SPDX-License-Identifier: MIT
#pragma once
#include "Dsp.h"
#include "Spectral.h"
#include "Space.h"

namespace texel {
class Engine {
    static constexpr int Polyphony = 8;
    Patch patch{};
    dsp::Sustain body;
    dsp::Shaper shaper{};
    dsp::Ambience ambience{};
    dsp::Voice voices[Polyphony]{};
    dsp::Spectrum spectrum{};
    dsp::SpectralVoice layers[Polyphony]{};
    float rate = 0, spread = 0;
    unsigned serial = 0;
    bool ready = false, damper = false;
    dsp::Expression expression{};
    // Render a bounded continuation of a stolen voice. The ring is
    // shared by all eight voices, including simultaneous replacements.
    static constexpr int Fade = 256;
    float tailL[Fade]{}, tailR[Fade]{};
    int head = 0, pending = 0;
    void retire(dsp::Voice& voice) {
        auto& layer = layers[&voice - voices];
        if (spectrum.active ? layer.first : !voice.attackSamples) return;
        const int n = int(dsp::clip(rate * .002f, 8, Fade));
        float l[Fade]{}, r[Fade]{};
        if (spectrum.active)
            layer.mix(l, r, n, voice, patch, spectrum, rate, body.start, body.end, spread);
        else
            voice.mix(l, r, n, patch, patch.params, rate, spread, body.start, body.end);
        for (int i = 0; i < n; ++i) {
            const float t = float(i) / (n - 1);
            const float gain = 1 - t*t*(3 - 2*t);
            const int k = (head + i) & (Fade - 1);
            tailL[k] += gain * l[i];
            tailR[k] += gain * r[i];
        }
        pending = n;
    }
    void clear() {
        for (int i = 0; i < Fade; ++i) tailL[i] = tailR[i] = 0;
        pending = head = 0;
        shaper.reset(patch.params, rate);
        ambience.reset(patch.params, rate);
        for (auto& voice : voices) voice.alive = false;
        serial = 0;
        damper = false;
        expression = {};
    }
public:
    void reset(double sampleRate) {
        rate = sampleRate >= 8000 && sampleRate <= 384000 ? float(sampleRate) : 48000;
        clear();
    }
    // A nonempty detail must outlive playback, through the next setPatch.
    void setPatch(const Patch& src, const Detail* detail = nullptr) {
        if (!rate) reset(48000);
        spectrum.bind(detail, src.duration);
        patch = src;
        if (spectrum.active) body.locate(spectrum.envelope);
        else body.locate(patch);
        spread = dsp::root(1 - patch.correlation * patch.correlation);
        ready = true;
        clear();
    }
    void set(int param, float value) {
        if (param < 0 || param >= Parameters || !(value >= 0 && value <= 1)) return;
        patch.params[param] = param == Mode ? .5f * int(value * 2 + .5f) :
                              param == Loop ? float(value >= .5f) : value;
    }
    bool active() const {
        if (!ready) return false;
        if (pending || shaper.active() || ambience.active()) return true;
        for (const auto& v : voices) if (v.alive) return true;
        return false;
    }
    void bend(float semitones, int id = -1) {
        if (!(semitones >= -48 && semitones <= 48)) return;
        if (id < 0) expression.bend = semitones;
        for (auto& v : voices) if (v.alive) {
            if (id < 0) v.global.bend = semitones;
            else if (v.id == id) v.tuning = semitones;
        }
    }
    void pressure(float value, int id = -1, int key = -1) {
        if (!(value >= 0 && value <= 1)) return;
        const bool global = id < 0 && key < 0;
        if (global) expression.pressure = value;
        for (auto& v : voices) if (v.alive) {
            if (global) v.global.pressure = value;
            else if (id >= 0 ? v.id == id : v.key == key) v.pressure = value;
        }
    }
    void wheel(float value) {
        if (!(value >= 0 && value <= 1)) return;
        expression.wheel = value;
        for (auto& v : voices) if (v.alive) v.global.wheel = value;
    }
    void pedal(bool down) {
        damper = down;
        if (down) return;
        for (auto& v : voices) if (v.alive && v.latched) {
            v.latched = false;
            v.releasing = true;
        }
    }
    void on(int key, float velocity, int id, float tuning = 0) {
        if (!ready || key < 0 || key > 127 || !(velocity > 0 && velocity <= 1)) return;
        if (!active()) {
            shaper.reset(patch.params, rate);
            ambience.reset(patch.params, rate);
        }
        float from = 0;
        if (patch.params[Glide] && patch.params[Mode] == .5f) {
            const dsp::Voice* latest = nullptr;
            for (const auto& v : voices) {
                if (v.alive && !v.releasing && !v.latched && v.mode == 1 &&
                    (!latest || serial - v.serial < serial - latest->serial)) latest = &v;
            }
            if (latest) from = latest->key - key + float(latest->gesture.slide)*latest->gesture.interval;
        }
        dsp::Voice* pick = voices;
        for (auto& v : voices) {
            if (!v.alive) { pick = &v; break; }
            if (v.priority() != pick->priority() ? v.priority() < pick->priority() :
                serial - v.serial > serial - pick->serial)
                pick = &v;
        }
        if (pick->alive) retire(*pick);
        pick->start(key, id, velocity, patch, ++serial, rate);
        pick->gesture.start(patch.params, from, rate);
        pick->global = expression;
        pick->tuning = tuning >= -48 && tuning <= 48 ? tuning : 0;
        pick->pressure = 0;
        if (spectrum.active) layers[pick - voices].start(patch.seed, serial, spectrum, pick->filterRate(rate));
    }
    void off(int key, int id) {
        for (auto& v : voices) {
            if (v.alive && v.mode && !v.releasing && (id >= 0 ? v.id == id : v.key == key)) {
                if (damper) v.latched = true;
                else v.releasing = true;
            }
        }
    }
    // A rack may have dozens of zones but only a few held keys. Tell
    // hosts when both output channels are empty. A quiet filter or
    // saturator can have state below the active() threshold, so keep
    // processing those tails to preserve sample-for-sample continuity.
    bool render(float* left, float* right, int count) {
        for (int i = 0; i < count; i++) left[i] = right[i] = 0;
        if (!ready || (!shaper.filtered && !shaper.driven && !active())) return false;
        for (int i = 0; i < count && pending; ++i, --pending) {
            left[i] = tailL[head];
            right[i] = tailR[head];
            tailL[head] = tailR[head] = 0;
            head = (head + 1) & (Fade - 1);
        }
        for (auto& v : voices) {
            if (!v.alive) continue;
            if (spectrum.active) {
                layers[&v - voices].mix(left, right, count, v, patch, spectrum, rate, body.start, body.end, spread);
            } else v.mix(left, right, count, patch, patch.params, rate, spread, body.start, body.end);
        }
        for (int i = 0; i < count; i++) {
            shaper.tick(left[i], right[i], patch.params, rate);
            ambience.tick(left[i], right[i], patch.params, rate, shaper.mod);
            left[i] = dsp::protect(left[i]);
            right[i] = dsp::protect(right[i]);
        }
        return true;
    }
};
} // namespace texel
