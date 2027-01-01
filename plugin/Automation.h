// SPDX-License-Identifier: MIT
#pragma once
#include "Texel.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"
#include <algorithm>
#include <cmath>

namespace texel::plugin {

// Performance inputs are host parameters, outside the saved sound.
enum HostParameter { PitchBend = Parameters, ModWheel, Damper, Aftertouch, HostParameters };
inline float initial(int id) { return id < Parameters ? Initial[id] : id == PitchBend ? .5f : 0; }

inline float normalized(int id, double v) {
    const double x = std::clamp(v, 0.0, 1.0);
    return float(id == Damper || id == Loop ? std::round(x) : id == Mode ? std::round(2 * x) / 2 : x);
}

// VST 3 measures straight line segments from the previous block's last
// sample, at offset -1. The mode switch holds until its next point.
class Curve {
    Steinberg::Vst::IParamValueQueue* queue = nullptr;
    int id = 0;
    int remaining = 0;
    int index = 0;
    int prev = -1;
    int next = -1;
    int end = 0;
    double a = 0;
    double b = 0;

    void advance() {
        while (remaining > 0) {
            --remaining;
            Steinberg::int32 pos;
            double v;
            if (queue->getPoint(index++, pos, v) != Steinberg::kResultOk) continue;
            if (pos <= prev || pos >= end || !std::isfinite(v)) continue;
            next = pos;
            b = normalized(id, v);
            return;
        }
        next = end;
    }

public:
    void start(Steinberg::Vst::IParamValueQueue* source, int param, float current, int frames) {
        queue = source;
        id = param;
        a = current;
        end = std::max(1, frames);
        remaining = std::min<int>(end, queue->getPointCount());
        advance();
    }

    bool pending() const { return next >= 0 && next < end; }

    float at(int sample) {
        if (sample == next) {
            a = b;
            prev = next;
            advance();
            return float(a);
        }
        if (id == Mode || id == Loop || id == Damper) return float(a);
        return float(a + (b - a) * double(sample - prev) / double(next - prev));
    }
};

} // namespace texel::plugin
