// SPDX-License-Identifier: MIT
#pragma once
#include "Automation.h"
#include "pluginterfaces/base/ustring.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstmidicontrollers.h"
#include "pluginterfaces/vst/ivstnoteexpression.h"

namespace texel::plugin {
using namespace Steinberg;
using namespace Steinberg::Vst;

class MusicalInput : public IMidiMapping, public INoteExpressionController {
    static bool accepts(int bus, int channel) {
        return bus == 0 && channel >= 0 && channel < 16;
    }
public:
    tresult PLUGIN_API getMidiControllerAssignment(int32 bus, int16 channel, CtrlNumber cc, ParamID& id) override {
        if (!accepts(bus, channel)) return kResultFalse;
        switch (cc) {
            case kPitchBend: id = PitchBend; break;
            case kAfterTouch: id = Aftertouch; break;
            case kCtrlModWheel: id = ModWheel; break;
            case kCtrlSustainOnOff: id = Damper; break;
            default: return kResultFalse;
        }
        return kResultTrue;
    }

    int32 PLUGIN_API getNoteExpressionCount(int32 bus, int16 channel) override {
        return accepts(bus, channel) ? 2 : 0;
    }
    tresult PLUGIN_API getNoteExpressionInfo(int32 bus, int16 channel, int32 index,
                                              NoteExpressionTypeInfo& info) override {
        if (index < 0 || index >= getNoteExpressionCount(bus, channel)) return kResultFalse;
        const bool pitch = index == 0;
        info = {};
        info.typeId = pitch ? kTuningTypeID : kExpressionTypeID;
        UString(info.title, 128).assign(pitch ? STR16("Tuning") : STR16("Pressure"));
        UString(info.shortTitle, 128).assign(pitch ? STR16("Tune") : STR16("Press"));
        UString(info.units, 128).assign(pitch ? STR16("st") : STR16("%"));
        info.unitId = -1;
        // Steinberg's Tuning covers 240 semitones. Advertise +/-48.
        if (pitch) {
            info.valueDesc = {.5, .3, .7, 0};
            info.flags = NoteExpressionTypeInfo::kIsBipolar;
        } else info.valueDesc = {0, 0, 1, 0};
        return kResultTrue;
    }
    tresult PLUGIN_API getNoteExpressionStringByValue(int32 bus, int16 channel, NoteExpressionTypeID id,
                                                       double value, String128 text) override {
        if (!accepts(bus, channel) || !text || !(value >= 0 && value <= 1) ||
            (id != kTuningTypeID && id != kExpressionTypeID)) return kResultFalse;
        const double plain = id == kTuningTypeID ? (value-.5)*240 : value*100;
        return UString(text, 128).printFloat(plain, 3) ? kResultTrue : kResultFalse;
    }
    tresult PLUGIN_API getNoteExpressionValueByString(int32 bus, int16 channel, NoteExpressionTypeID id,
                                                       const TChar* text, double& value) override {
        double plain;
        if (!accepts(bus, channel) || !text || !UString128(text).scanFloat(plain) ||
            !std::isfinite(plain)) return kResultFalse;
        if (id == kTuningTypeID && std::abs(plain) <= 48) value = plain/240 + .5;
        else if (id == kExpressionTypeID && plain >= 0 && plain <= 100) value = plain/100;
        else return kResultFalse;
        return kResultTrue;
    }
};

} // namespace texel::plugin
