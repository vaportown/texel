// SPDX-License-Identifier: MIT
#include "public.sdk/source/vst/vstsinglecomponenteffect.h"
#include "public.sdk/source/main/pluginfactory_constexpr.h"
#include "pluginterfaces/base/ustring.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "Automation.h"
#include "Panel.h"
#include "State.h"
#include <string_view>

namespace texel::plugin {
using namespace Steinberg;
using namespace Steinberg::Vst;

static DECLARE_UID(uid, 0x54455845, 0x4C314A7D, 0x996C8D73, 0x4EC251A3);

class Gain final : public RangeParameter {
    // Hosts require a finite minimum, including at the mute position.
    static constexpr double floorDB = -144;
public:
    Gain() : RangeParameter(STR16("Level"), Level, STR16("dB"), floorDB, 20 * std::log10(2.), 0) {
        getInfo().defaultNormalizedValue = Initial[Level];
        setNormalized(Initial[Level]);
        setPrecision(1);
    }
    double toPlain(double n) const override {
        if (n <= 0) return floorDB;
        if (n == Initial[Level]) return 0;
        const double gain = n <= .7 ? n / .7 : 1 + (n - .7) / .3;
        return std::max(floorDB, 20 * std::log10(gain));
    }
    double toNormalized(double db) const override {
        if (db <= floorDB) return 0;
        const double gain = std::pow(10., db / 20);
        return gain <= 1 ? .7 * gain : std::min(1., .7 + (gain - 1) * .3);
    }
    void toString(double n, String128 text) const override {
        if (n == 0) UString(text, 128).assign(STR16("Mute"));
        else RangeParameter::toString(n, text);
    }
    bool fromString(const TChar* text, double& n) const override {
        if (std::basic_string_view<TChar>(text) != STR16("Mute")) return RangeParameter::fromString(text, n);
        n = 0;
        return true;
    }
};

class Duration final : public RangeParameter {
public:
    Duration() : RangeParameter(STR16("Time"), Time, STR16("x"), .25, 4, 1) {
        getInfo().defaultNormalizedValue = Initial[Time];
        setNormalized(Initial[Time]);
        setPrecision(2);
    }
    double toPlain(double n) const override { return std::exp2(4 * n - 2); }
    double toNormalized(double x) const override { return .25 * std::log2(std::clamp(x, .25, 4.)) + .5; }
};

class Instrument final : public SingleComponentEffect, public Controls {
    // Only the UI thread reads the selected patch, including for serialization.
    Selection selected{};
    int bank = 0;
    PatchMailbox mailbox;
    std::atomic<Tagged> visible[Parameters]{};
    std::atomic<Tagged> edits[Parameters]{};
    std::atomic<unsigned> audition[4]{};
    std::atomic<int> playing{-1};

    // Only the audio thread touches this state during processing.
    Engine engine{};
    uint32_t generation = 0;
    float values[Parameters]{};
    unsigned keys[4]{};
    int lastKey = -1;

    void load(const Patch& p, int index) {
        bank = index;
        selected.patch = p;
        if (++selected.generation == 0) ++selected.generation;
        for (int i = 0; i < Parameters; ++i) {
            edits[i].store(0);
            setParamNormalized(i, p.params[i]);
        }
        releaseKeys();
        mailbox.publish(selected);
    }

    void resetVoices() {
        engine.reset(processSetup.sampleRate);
        lastKey = -1;
        playing.store(-1);
        for (auto& mask : keys) mask = 0;
    }

    void apply(int id, float v) {
        if (v == values[id]) return;
        values[id] = v;
        engine.set(id, v);
    }

    void startBlock() {
        if (const auto* incoming = mailbox.take()) {
            generation = incoming->generation;
            engine.setPatch(incoming->patch);
            std::copy_n(incoming->patch.params, Parameters, values);
            for (auto& mask : keys) mask = 0;
            lastKey = -1;
        }
        for (int i = 0; i < Parameters; ++i) {
            Tagged change = edits[i].load();
            if (change && (change >> 32) == generation &&
                edits[i].compare_exchange_strong(change, 0)) apply(i, valueOf(change));
        }
    }

    void auditionKeys() {
        for (unsigned word = 0; word < 4; ++word) {
            const unsigned down = audition[word].load();
            unsigned changed = down ^ keys[word];
            keys[word] = down;
            for (int bit = 0; changed; ++bit, changed >>= 1) {
                if (!(changed & 1)) continue;
                const int key = int(word) * 32 + bit;
                const int id = 0x40000000 + key;
                if (down & (1u << bit)) {
                    engine.on(key, .85f, id);
                    lastKey = key;
                } else engine.off(key, id);
            }
        }
    }

    void midi(const Event& e) {
        if (e.busIndex != 0) return;
        if (e.type == Event::kNoteOnEvent) {
            const auto& n = e.noteOn;
            if (n.pitch < 0 || n.pitch > 127 || !std::isfinite(n.velocity)) return;
            if (n.velocity > 0) {
                engine.on(n.pitch, std::min(n.velocity, 1.f), n.noteId);
                lastKey = n.pitch;
            } else if (n.velocity == 0) engine.off(n.pitch, n.noteId);
        } else if (e.type == Event::kNoteOffEvent) {
            const auto& n = e.noteOff;
            if (n.pitch >= 0 && n.pitch <= 127) engine.off(n.pitch, n.noteId);
        }
    }

    Display display() override {
        const auto& p = selected.patch;
        Display d{selected.generation, p.name, p.envelope, p.root, p.duration,
                  bank, playing.load(), {}};
        for (int i = 0; i < Parameters; ++i) d.values[i] = float(getParamNormalized(i));
        return d;
    }

    void adjust(int id, float v, int phase) override {
        if (phase == 0) beginEdit(id);
        if (phase == 1) {
            const auto x = normalized(id, v);
            setParamNormalized(id, x);
            edits[id].store(tag(selected.generation, x));
            performEdit(id, x);
        }
        if (phase == 2) endEdit(id);
    }

    void select(int index) override {
        load(factory(index), index);
        setDirty(true);
        if (auto* handler = getComponentHandler()) handler->restartComponent(kParamValuesChanged);
    }

    void preview(int key, bool down) override {
        const unsigned bit = 1u << (key % 32);
        if (down) audition[key / 32].fetch_or(bit);
        else audition[key / 32].fetch_and(~bit);
    }

    void releaseKeys() override {
        for (auto& word : audition) word.store(0);
    }

#ifdef __APPLE__
    IPlugView* PLUGIN_API createView(FIDString name) override {
        if (!name || std::strcmp(name, ViewType::kEditor)) return nullptr;
        return panel(this, this);
    }
#endif

public:
    static FUnknown* create(void*) { return static_cast<IComponent*>(new Instrument); }

    tresult PLUGIN_API initialize(FUnknown* host) override {
        const auto result = SingleComponentEffect::initialize(host);
        if (result != kResultOk) return result;
        addEventInput(STR16("MIDI"));
        addAudioOutput(STR16("Stereo"), SpeakerArr::kStereo);
        auto range = [this](int id, const TChar* title, const TChar* units, int low, int high) {
            auto* p = new RangeParameter(title, id, units, low, high,
                                         low + Initial[id] * float(high - low));
            p->setPrecision(1);
            parameters.addParameter(p);
        };
        parameters.addParameter(new Gain);
        range(Tune, STR16("Tune"), STR16("st"), -24, 24);
        range(Color, STR16("Color"), STR16("dB"), -12, 12);
        range(Motion, STR16("Motion"), STR16("%"), 0, 200);
        parameters.addParameter(new Duration);
        range(Width, STR16("Width"), STR16("%"), 0, 200);
        range(Noise, STR16("Noise"), STR16("%"), 0, 200);
        auto* modes = new StringListParameter(STR16("Mode"), Mode);
        for (auto label : {STR16("Hit"), STR16("Note"), STR16("Texture")}) modes->appendString(label);
        parameters.addParameter(modes);
        load(factory(0), 0);
        return kResultOk;
    }

    tresult PLUGIN_API setBusArrangements(SpeakerArrangement*, int32 ins,
                                           SpeakerArrangement* out, int32 outs) override {
        return !ins && outs == 1 && out && *out == SpeakerArr::kStereo ? kResultOk : kResultFalse;
    }

    tresult PLUGIN_API setupProcessing(ProcessSetup& setup) override {
        if (!(setup.sampleRate >= 8000 && setup.sampleRate <= 384000) ||
            setup.maxSamplesPerBlock < 0) return kInvalidArgument;
        const auto result = SingleComponentEffect::setupProcessing(setup);
        if (result == kResultOk) resetVoices();
        return result;
    }

    tresult PLUGIN_API setActive(TBool active) override {
        if (!active) releaseKeys();
        resetVoices();
        return kResultOk;
    }

    tresult PLUGIN_API setProcessing(TBool enabled) override {
        if (!enabled) resetVoices();
        return kResultOk;
    }

    uint32 PLUGIN_API getTailSamples() override {
        // Include the last decoder frame of an eight-second hit at 4x time.
        return uint32(std::ceil(32.01 * processSetup.sampleRate));
    }

    ParamValue PLUGIN_API getParamNormalized(ParamID id) override {
        return id < Parameters ? valueOf(visible[id].load()) : 0;
    }

    tresult PLUGIN_API setParamNormalized(ParamID id, ParamValue v) override {
        if (id >= Parameters || !std::isfinite(v)) return kInvalidArgument;
        const float x = normalized(int(id), v);
        visible[id].store(tag(selected.generation, x));
        return SingleComponentEffect::setParamNormalized(id, x);
    }

    tresult PLUGIN_API getState(IBStream* stream) override {
        auto patch = selected.patch;
        for (int i = 0; i < Parameters; ++i) patch.params[i] = float(getParamNormalized(i));
        Bytes output{};
        encode(patch, output.data());
        return transfer(stream, output, true) ? kResultOk : kResultFalse;
    }

    tresult PLUGIN_API setState(IBStream* stream) override {
        Bytes input{};
        Patch patch{};
        if (!transfer(stream, input, false) || !decode(patch, input.data(), PatchBytes))
            return kResultFalse;
        load(patch, factoryIndex(patch));
        return kResultOk;
    }

    // Some hosts restore both interfaces on a combined component. The
    // processor chunk holds the entire patch. The panel has no private state.
    tresult PLUGIN_API setComponentState(IBStream* stream) override { return setState(stream); }
    tresult PLUGIN_API getEditorState(IBStream*) override { return kResultOk; }
    tresult PLUGIN_API setEditorState(IBStream*) override { return kResultOk; }

    tresult PLUGIN_API process(ProcessData& data) override {
        const int frames = data.numSamples;
        if (frames < 0 || frames > processSetup.maxSamplesPerBlock) return kInvalidArgument;
        if (frames && (data.symbolicSampleSize != kSample32 || data.numOutputs != 1 ||
                       !data.outputs || data.outputs[0].numChannels != 2 ||
                       !data.outputs[0].channelBuffers32 || !data.outputs[0].channelBuffers32[0] ||
                       !data.outputs[0].channelBuffers32[1])) return kInvalidArgument;

        startBlock();
        Curve curves[Parameters];
        Tagged before[Parameters]{};
        if (auto* changes = data.inputParameterChanges) {
            const int count = changes->getParameterCount();
            for (int i = 0; i < count; ++i) {
                auto* q = changes->getParameterData(i);
                if (!q) continue;
                const auto id = q->getParameterId();
                if (id >= Parameters || curves[id].pending()) continue;
                before[id] = visible[id].load();
                curves[id].start(q, int(id), values[id], frames);
            }
        }

        if (frames) auditionKeys();
        auto* events = data.inputEvents;
        const int count = events ? events->getEventCount() : 0;
        int event = 0;
        for (int pos = 0;;) {
            int until = frames;
            for (int id = 0; id < Parameters; ++id) {
                if (!curves[id].pending()) continue;
                apply(id, curves[id].at(pos));
                if (curves[id].pending()) until = pos + 1;
            }
            // A flush with no audio can deliver parameter values at offset zero.
            if (!frames) break;
            while (event < count) {
                Event e{};
                if (events->getEvent(event, e) == kResultOk) {
                    if (e.sampleOffset > pos) {
                        until = std::min<int>(until, e.sampleOffset);
                        break;
                    }
                    if (e.sampleOffset == pos) midi(e);
                }
                ++event;
            }
            auto** out = data.outputs[0].channelBuffers32;
            engine.render(out[0] + pos, out[1] + pos, until - pos);
            pos = until;
            if (pos == frames) break;
        }
        for (int i = 0; i < Parameters; ++i) {
            if ((before[i] >> 32) == generation)
                visible[i].compare_exchange_strong(before[i], tag(generation, values[i]));
        }
        if (!engine.active()) lastKey = -1;
        playing.store(lastKey);
        if (frames) data.outputs[0].silenceFlags = 0;
        return kResultOk;
    }
};

} // namespace texel::plugin

BEGIN_FACTORY_DEF("TuneBuild", "https://tune.build/texel", "", 1)
    DEF_CLASS(texel::plugin::uid, Steinberg::PClassInfo::kManyInstances,
              kVstAudioEffectClass, "Texel", 0, "Instrument|Synth", TEXEL_VERSION,
              kVstVersionString, texel::plugin::Instrument::create, nullptr)
END_FACTORY
