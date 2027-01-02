// SPDX-License-Identifier: MIT
#include "public.sdk/source/vst/vstsinglecomponenteffect.h"
#include "public.sdk/source/main/pluginfactory_constexpr.h"
#include "pluginterfaces/base/ustring.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "Expression.h"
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

// Normalized automation stays linear in the host. Labels and text entry
// follow the same musical intervals and times as the renderer.
class Scaled final : public RangeParameter {
    int exponent;
public:
    Scaled(int id, const TChar* name, const TChar* unit, double low, double high,
           int power = 0, int precision = 3)
        : RangeParameter(name, id, unit, low, high, low), exponent(power) {
        getInfo().defaultNormalizedValue = Initial[id];
        setNormalized(Initial[id]);
        setPrecision(precision);
    }
    double toPlain(double n) const override {
        if (!exponent) return getMin()*std::exp2(n * std::log2(getMax()/getMin()));
        return getMin() + (getMax()-getMin()) * std::pow(n, exponent);
    }
    double toNormalized(double x) const override {
        x = std::clamp(x, getMin(), getMax());
        if (!exponent) return std::log2(x/getMin()) / std::log2(getMax()/getMin());
        return std::pow((x-getMin())/(getMax()-getMin()), 1./exponent);
    }
};

class Instrument final : public SingleComponentEffect, public Controls, public MusicalInput {
    // Only the UI thread reads the selected patch, including for serialization.
    Selection selected{};
    StateBuffer stateBuffer{};
    int bank = 0;
    // An editor session can reset to the captured curves even across view
    // detach. Only the resulting TXL2 detail goes into a preset or session.
    unsigned revision = 0;
    Detail captured;
    float hardness = .5f, damping = 0;
    PatchMailbox mailbox;
    std::atomic<Tagged> visible[HostParameters]{};
    std::atomic<Tagged> edits[Parameters]{};
    std::atomic<unsigned> audition[4]{};
    static_assert(std::atomic<float>::is_always_lock_free);
    std::atomic<float> strikes[128]{};
    std::atomic<int> playing{-1};

    // Only the audio thread touches this state during processing.
    HostEngine engine;
    uint32_t generation = 0;
    float values[HostParameters]{};
    unsigned keys[4]{};
    int lastKey = -1;

    void load(const Patch& p, int index) {
        ++revision;
        captured.size = 0;
        hardness = .5f;
        damping = 0;
        bank = index;
        selected.patch = p;
        if (++selected.generation == 0) ++selected.generation;
        for (int i = 0; i < Parameters; ++i) {
            edits[i].store(0);
            setParamNormalized(i, p.params[i]);
        }
        for (int i = Parameters; i < HostParameters; ++i) setParamNormalized(i, initial(i));
        releaseKeys();
        mailbox.publish(selected);
    }

    bool loadProgram(std::vector<unsigned char> bytes) {
        auto program = std::make_shared<Prepared>();
        Patch patch{};
        if (!program->load(std::move(bytes), patch)) return false;
        const auto& saved = program->data.bytes;
        selected.program = std::move(program);
        selected.detail.size = 0;
        load(patch, factoryIndex(saved.data(), unsigned(saved.size())));
        return true;
    }

    bool loadFactory(int index) {
        if (index < 0 || index >= FactoryCount) return false;
        const auto& program = programs[index];
        if (index >= PatchCount) {
            try {
                return loadProgram({program.bytes(), program.bytes() + program.size});
            } catch (const std::bad_alloc&) { return false; }
        }
        Patch patch{};
        if (!decode(patch, program.bytes(), program.size, &selected.detail)) return false;
        selected.program.reset();
        load(patch, index);
        return true;
    }

    void resetVoices() {
        engine.reset(processSetup.sampleRate);
        for (int i = Parameters; i < HostParameters; ++i) {
            values[i] = initial(i);
            auto old = visible[i].load();
            if ((old >> 32) == generation) visible[i].compare_exchange_strong(old, tag(generation, values[i]));
        }
        lastKey = -1;
        playing.store(-1);
        for (auto& mask : keys) mask = 0;
    }

    void apply(int id, float v) {
        if (v == values[id]) return;
        values[id] = v;
        switch (id) {
            case PitchBend: engine.bend(4*v - 2); break;
            case ModWheel: engine.wheel(v); break;
            case Damper: engine.pedal(v >= .5f); break;
            case Aftertouch: engine.pressure(v); break;
            default: engine.set(id, v);
        }
    }

    void startBlock() {
        if (const auto* incoming = mailbox.take()) {
            const bool strikeChanged = generation == incoming->generation;
            generation = incoming->generation;
            // The mailbox keeps the reader slot immutable until the next
            // successful take. No allocation or state copy on this thread.
            engine.setPatch(incoming->patch, &incoming->detail,
                incoming->program ? incoming->program->player.get() : nullptr);
            if (strikeChanged) {
                // Parameter ramps may have finished after the UI snapshot.
                // Keep the audio thread's latest controls and MIDI expression.
                for (int i = 0; i < Parameters; ++i) engine.set(i, values[i]);
                engine.bend(4*values[PitchBend] - 2);
                engine.wheel(values[ModWheel]);
                engine.pedal(values[Damper] >= .5f);
                engine.pressure(values[Aftertouch]);
            } else {
                std::copy_n(incoming->patch.params, Parameters, values);
                for (int i = Parameters; i < HostParameters; ++i) values[i] = initial(i);
            }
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
                    engine.on(key, strikes[key].load(), id);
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
                engine.on(n.pitch, std::min(n.velocity, 1.f), n.noteId, n.tuning * .01f);
                lastKey = n.pitch;
            } else if (n.velocity == 0) engine.off(n.pitch, n.noteId);
        } else if (e.type == Event::kPolyPressureEvent) {
            const auto& n = e.polyPressure;
            if (n.pitch >= 0 && n.pitch <= 127) engine.pressure(n.pressure, n.noteId, n.pitch);
        } else if (e.type == Event::kNoteExpressionValueEvent) {
            const auto& x = e.noteExpressionValue;
            if (x.noteId < 0 || !(x.value >= 0 && x.value <= 1)) return;
            if (x.typeId == kTuningTypeID) engine.bend(float((x.value-.5)*240), x.noteId);
            if (x.typeId == kExpressionTypeID) engine.pressure(float(x.value), x.noteId);
        } else if (e.type == Event::kNoteOffEvent) {
            const auto& n = e.noteOff;
            if (n.pitch >= 0 && n.pitch <= 127) engine.off(n.pitch, n.noteId);
        }
    }

    Display display() override {
        const auto& p = selected.patch;
        Display d{revision, selected.generation, p.name, p.envelope, p.root, p.duration,
                  bank, playing.load(), &selected.detail, &captured, hardness, damping,
                  selected.program ? int(selected.program->data.kind) : 0, {}};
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
        if (!loadFactory(index)) return;
        setDirty(true);
        if (auto* handler = getComponentHandler()) handler->restartComponent(kParamValuesChanged);
    }

    void strike(unsigned source, float contact, float loss,
                const unsigned char* bytes, unsigned size) override {
        // A WK message queued before a host recall must not alter the new patch.
        if (source != selected.generation || getParamNormalized(Mode) != 0 ||
            selected.patch.duration > 5 || !size || size != selected.detail.size ||
            !validDetail(bytes, size)) return;
        if (!captured.size) captured.assign(selected.detail);
        if (contact == .5f && loss == 0) selected.detail.assign(captured);
        else std::memcpy(selected.detail.bytes, bytes, size);
        hardness = contact;
        damping = loss;
        for (int i = 0; i < Parameters; ++i) selected.patch.params[i] = float(getParamNormalized(i));
        ++revision;
        releaseKeys();
        mailbox.publish(selected);
        setDirty(true);
    }

    void preview(int key, float velocity) override {
        const unsigned bit = 1u << (key % 32);
        if (velocity > 0) {
            strikes[key].store(velocity);
            audition[key / 32].fetch_or(bit);
        } else audition[key / 32].fetch_and(~bit);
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
    DEFINE_INTERFACES
        DEF_INTERFACE(IMidiMapping)
        DEF_INTERFACE(INoteExpressionController)
    END_DEFINE_INTERFACES(SingleComponentEffect)
    REFCOUNT_METHODS(SingleComponentEffect)

    static FUnknown* create(void*) { return static_cast<IComponent*>(new Instrument); }

    tresult PLUGIN_API initialize(FUnknown* host) override {
        const auto result = SingleComponentEffect::initialize(host);
        if (result != kResultOk) return result;
        addEventInput(STR16("MIDI"));
        addAudioOutput(STR16("Stereo"), SpeakerArr::kStereo);
        auto range = [this](int id, const TChar* title, const TChar* units, int low, int high) {
            auto* p = new RangeParameter(title, id, units, low, high,
                                         low + initial(id) * float(high - low));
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
        auto percent = [&](int id, const TChar* title) { range(id, title, STR16("%"), 0, 100); };
        parameters.addParameter(new Scaled(Attack, STR16("Attack"), STR16("s"), 0, 12, 3));
        parameters.addParameter(new Scaled(Decay, STR16("Decay"), STR16("s"), .004, 12.004, 3));
        percent(SustainLevel, STR16("Sustain"));
        parameters.addParameter(new Scaled(Release, STR16("Release"), STR16("x"), 1./64, 64));
        parameters.addParameter(new Scaled(Cutoff, STR16("Cutoff"), STR16("Hz"), 20, 20480, 0, 1));
        percent(Resonance, STR16("Resonance"));
        parameters.addParameter(new Scaled(Drive, STR16("Drive"), STR16("dB"), 0, 20*std::log10(8.), 1, 1));
        parameters.addParameter(new Scaled(Rate, STR16("Rate"), STR16("Hz"), .025, 25.6));
        parameters.addParameter(new Scaled(Vibrato, STR16("Vibrato"), STR16("ct"), 0, 200, 2, 1));
        percent(Tremolo, STR16("Tremolo"));
        percent(Autopan, STR16("Auto pan"));
        range(Sweep, STR16("Sweep"), STR16("oct"), 0, 6);
        parameters.addParameter(new Scaled(Glide, STR16("Glide"), STR16("s"), 0, 2, 2));
        percent(Neural, STR16("Neural"));
        percent(Chorus, STR16("Chorus"));
        parameters.addParameter(new Scaled(Delay, STR16("Delay"), STR16("ms"), 15, 960, 0, 1));
        percent(Feedback, STR16("Feedback"));
        percent(Echo, STR16("Echo"));
        parameters.addParameter(new Scaled(Size, STR16("Size"), STR16("s"), .4, 12.8));
        percent(Damping, STR16("Damping"));
        percent(Space, STR16("Space"));
        parameters.addParameter(new Scaled(Sensitivity, STR16("Velocity"), nullptr, 0, 4, 2, 2));
        percent(Touch, STR16("Touch"));
        percent(KeyTime, STR16("Key speed"));
        percent(KeyPan, STR16("Key pan"));
        parameters.addParameter(new RangeParameter(STR16("Loop"), Loop, nullptr, 0, 1, 1, 1));
        percent(Taper, STR16("Taper"));
        range(Drift, STR16("Drift"), STR16("ct"), 0, 25);
        range(PitchBend, STR16("Pitch bend"), STR16("st"), -2, 2);
        percent(ModWheel, STR16("Mod wheel"));
        parameters.addParameter(new RangeParameter(STR16("Damper"), Damper, nullptr, 0, 1, 0, 1));
        percent(Aftertouch, STR16("Aftertouch"));
        return loadFactory(0) ? kResultOk : kResultFalse;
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
        // Allow a 30-second one-shot at 4x, then the delay and room decay.
        return uint32(std::ceil(195 * processSetup.sampleRate));
    }

    ParamValue PLUGIN_API getParamNormalized(ParamID id) override {
        return id < HostParameters ? valueOf(visible[id].load()) : 0;
    }

    tresult PLUGIN_API setParamNormalized(ParamID id, ParamValue v) override {
        if (id >= HostParameters || !std::isfinite(v)) return kInvalidArgument;
        const float x = normalized(int(id), v);
        visible[id].store(tag(selected.generation, x));
        return SingleComponentEffect::setParamNormalized(id, x);
    }

    tresult PLUGIN_API getState(IBStream* stream) override {
        auto patch = selected.patch;
        for (int i = 0; i < Parameters; ++i) patch.params[i] = float(getParamNormalized(i));
        if (selected.program) {
            try {
                auto bytes = selected.program->save(patch);
                return transfer(stream,bytes.data(),int32(bytes.size()),true) ? kResultOk : kResultFalse;
            } catch (const std::bad_alloc&) { return kOutOfMemory; }
        }
        const auto size = encode(patch, stateBuffer.data(), stateBuffer.size(), &selected.detail);
        if (!size) return kResultFalse;
        return transfer(stream, stateBuffer.data(), int32(size), true) ? kResultOk : kResultFalse;
    }

    tresult PLUGIN_API setState(IBStream* stream) override {
        std::vector<unsigned char> bytes;
        unsigned size = 0;
        Patch patch{};
        try {
            size = readState(stream, stateBuffer, bytes);
            if (!size) return kResultFalse;
            if (!bytes.empty()) return loadProgram(std::move(bytes)) ? kResultOk : kResultFalse;
        } catch (const std::bad_alloc&) { return kOutOfMemory; }
        if (!size || !decode(patch, stateBuffer.data(), size, &selected.detail)) return kResultFalse;
        selected.program.reset();
        load(patch, factoryIndex(stateBuffer.data(), size));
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
        Curve curves[HostParameters];
        Tagged before[HostParameters]{};
        if (auto* changes = data.inputParameterChanges) {
            const int count = changes->getParameterCount();
            for (int i = 0; i < count; ++i) {
                auto* q = changes->getParameterData(i);
                if (!q) continue;
                const auto id = q->getParameterId();
                if (id >= HostParameters || curves[id].pending()) continue;
                before[id] = visible[id].load();
                curves[id].start(q, int(id), values[id], frames);
            }
        }

        if (frames) auditionKeys();
        auto* events = data.inputEvents;
        const int count = events ? events->getEventCount() : 0;
        int event = 0;
        bool rendered = false;
        for (int pos = 0;;) {
            int until = frames;
            for (int id = 0; id < HostParameters; ++id) {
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
            rendered |= engine.render(out[0] + pos, out[1] + pos, until - pos);
            pos = until;
            if (pos == frames) break;
        }
        for (int i = 0; i < HostParameters; ++i) {
            if ((before[i] >> 32) == generation)
                visible[i].compare_exchange_strong(before[i], tag(generation, values[i]));
        }
        if (!engine.active()) lastKey = -1;
        playing.store(lastKey);
        if (frames) data.outputs[0].silenceFlags = rendered ? 0 : 3;
        return kResultOk;
    }
};

} // namespace texel::plugin

BEGIN_FACTORY_DEF("TuneBuild", "https://tune.build/texel", "", 1)
    DEF_CLASS(texel::plugin::uid, Steinberg::PClassInfo::kManyInstances,
              kVstAudioEffectClass, "Texel", 0, "Instrument|Synth", TEXEL_VERSION,
              kVstVersionString, texel::plugin::Instrument::create, nullptr)
END_FACTORY
