// SPDX-License-Identifier: MIT
#pragma once
#include "Texel.h"
#include "public.sdk/source/vst/vsteditcontroller.h"

namespace texel::plugin {

struct Display {
    unsigned revision;
    const char* name;
    const float* envelope;
    float root;
    float duration;
    int factory;
    int playing;
    const Detail* detail;
    float values[Parameters];
};

struct Controls {
    virtual Display display() = 0;
    virtual void adjust(int param, float value, int phase) = 0;
    virtual void select(int index) = 0;
    virtual void preview(int key, float velocity) = 0;
    virtual void releaseKeys() = 0;
protected:
    ~Controls() = default;
};

#ifdef __APPLE__
Steinberg::IPlugView* panel(Steinberg::Vst::EditController* owner, Controls* controls);
#endif

} // namespace texel::plugin
