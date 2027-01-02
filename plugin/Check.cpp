// SPDX-License-Identifier: MIT
// Exercise the actual VST3 module with the SDK's host, event lists, and
// preset reader. No DAW, hardware audio, or plug-in installation is involved.
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/eventlist.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/vstpresetfile.h"
#include "public.sdk/source/common/memorystream.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "State.h"
#include "Expression.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <vector>
#include <memory>

using namespace Steinberg;
using namespace Steinberg::Vst;
using namespace texel;
using texel::plugin::HostParameters;
using texel::plugin::initial;
using texel::plugin::ProgramData;

#ifdef __APPLE__
void checkPanel(IEditController* controller, IAudioProcessor* processor);
#endif

namespace {
#define REQUIRE(x) do { if (!(x)) throw std::runtime_error(#x); } while (0)

std::vector<unsigned char> state(IComponent* instance) {
    MemoryStream saved;
    REQUIRE(instance->getState(&saved) == kResultOk);
    REQUIRE(saved.getSize() >= 8 && saved.getSize() <= ProgramData::Limit);
    std::vector<unsigned char> bytes(size_t(saved.getSize()));
    std::memcpy(bytes.data(), saved.getData(), bytes.size());
    Patch patch{};
    Detail extra;
    if (binary::word(bytes.data()) == ProgramData::Magic) {
        auto program = std::make_unique<ProgramData>();
        program->bytes=bytes;
        REQUIRE(program->parse(patch));
    } else REQUIRE(decode(patch, bytes.data(), unsigned(bytes.size()), &extra));
    return bytes;
}

Patch compact(int i) {
    Patch patch{};
    const auto& p = programs[i];
    REQUIRE(p.size == PatchBytes && decode(patch, p.bytes(), p.size));
    return patch;
}

void recall(IComponent* instance, int i, bool automation = false) {
    const auto& p = programs[i];
    std::vector<unsigned char> bytes(p.bytes(), p.bytes() + p.size);
    MemoryStream stream(bytes.data(), bytes.size());
    REQUIRE(instance->setState(&stream) == kResultOk);
    const auto saved = state(instance);
    REQUIRE(texel::plugin::factoryIndex(saved.data(), unsigned(saved.size())) == i);
    if (!automation) REQUIRE(saved == bytes);
}

void checkDetails(IComponent* instance) {
    const auto saved = state(instance);
    REQUIRE(saved.size() > ExtendedBytes);
    auto corrupt = saved;
    // Keep a valid checksum but damage the required envelope.
    binary::put(corrupt.data() + ExtendedBytes - 4, 0);
    binary::put(corrupt.data() + corrupt.size() - 4, binary::checksum(corrupt.data(), unsigned(corrupt.size())));
    MemoryStream stream(corrupt.data(), corrupt.size());
    REQUIRE(instance->setState(&stream) != kResultOk);
    REQUIRE(state(instance) == saved);

    // The first curve begins with its own length after the slot count.
    // Its time must stay at zero. Its gain is independently editable.
    constexpr unsigned envelope = ExtendedBytes - 4 + 2 + 2;
    corrupt = saved;
    corrupt[envelope] ^= 1;
    binary::put(corrupt.data() + corrupt.size() - 4, binary::checksum(corrupt.data(), unsigned(corrupt.size())));
    MemoryStream invalidTime(corrupt.data(), corrupt.size());
    REQUIRE(instance->setState(&invalidTime) != kResultOk);
    REQUIRE(state(instance) == saved);

    auto edited = saved;
    // A changed model with a factory name is a custom patch.
    edited[envelope + 2] ^= 1;
    binary::put(edited.data() + edited.size() - 4, binary::checksum(edited.data(), unsigned(edited.size())));
    REQUIRE(texel::plugin::factoryIndex(edited.data(), unsigned(edited.size())) == -1);
    MemoryStream input(edited.data(), edited.size());
    REQUIRE(instance->setState(&input) == kResultOk && state(instance) == edited);
}

void restore(IComponent* instance, const Patch& patch) {
    std::vector<unsigned char> bytes(encodedBytes(patch));
    REQUIRE(encode(patch, bytes.data(), unsigned(bytes.size())) == bytes.size());
    MemoryStream stream(bytes.data(), bytes.size());
    REQUIRE(instance->setState(&stream) == kResultOk);
    REQUIRE(state(instance) == bytes);
}

void badState(IComponent* instance) {
    const auto saved = state(instance);
    auto reject = [&](void* data, int count) {
        MemoryStream input(data, count);
        REQUIRE(instance->setState(&input) != kResultOk);
        REQUIRE(state(instance) == saved);
    };
    auto corrupted = saved;
    reject(corrupted.data(), 0);
    reject(corrupted.data(), PatchBytes - 1);
    corrupted[2] ^= 1;
    reject(corrupted.data(), PatchBytes);
    corrupted = saved;
    corrupted.back() ^= 1;
    reject(corrupted.data(), PatchBytes);
    auto invalid = compact(1);
    invalid.params[Mode] = .25f;
    REQUIRE(encode(invalid, corrupted.data(), corrupted.size()) == corrupted.size());
    reject(corrupted.data(), PatchBytes);
    invalid = compact(2);
    invalid.weights[17] = std::numeric_limits<float>::quiet_NaN();
    REQUIRE(encode(invalid, corrupted.data(), corrupted.size()) == corrupted.size());
    reject(corrupted.data(), PatchBytes);
    std::vector<unsigned char> extra(saved.begin(), saved.end());
    extra.push_back(0);
    reject(extra.data(), int(extra.size()));
}

void event(EventList& list, bool on, int offset, int key, int noteId) {
    Event e{};
    e.sampleOffset = offset;
    if (on) {
        e.type = Event::kNoteOnEvent;
        e.noteOn.pitch = int16(key);
        e.noteOn.velocity = 1;
        e.noteOn.noteId = noteId;
    } else {
        e.type = Event::kNoteOffEvent;
        e.noteOff.pitch = int16(key);
        e.noteOff.noteId = noteId;
    }
    REQUIRE(list.addEvent(e) == kResultOk);
}

void point(ParameterChanges& automation, ParamID id, int offset, double value) {
    int32 index = 0;
    auto* queue = automation.addParameterData(id, index);
    REQUIRE(queue && queue->addPoint(offset, value, index) == kResultOk);
}

constexpr int block = 509;
struct Buffer {
    float left[block]{};
    float right[block]{};
    float* channels[2]{left, right};
    uint64_t silence = 0;

    void play(IAudioProcessor* processor, int n, IEventList* events = nullptr,
              IParameterChanges* edits = nullptr) {
        AudioBusBuffers out;
        out.numChannels = 2;
        out.channelBuffers32 = channels;
        ProcessData data;
        data.numSamples = n;
        data.numOutputs = 1;
        data.outputs = &out;
        data.inputEvents = events;
        data.inputParameterChanges = edits;
        REQUIRE(n <= block);
        REQUIRE(processor->process(data) == kResultOk);
        silence = out.silenceFlags;
        for (auto* channel : channels)
            for (int j = 0; j < n; ++j) REQUIRE(std::abs(channel[j]) <= 1);
    }
};

void controllerValues(IEditController* controller) {
    REQUIRE(controller->setParamNormalized(HostParameters, .5) != kResultOk);
    REQUIRE(controller->setParamNormalized(Time, std::numeric_limits<double>::quiet_NaN()) != kResultOk);
    REQUIRE(controller->getParamNormalized(Time) == Initial[Time]);
    for (int id = 0; id < Parameters; ++id) {
        for (double n : {0., .5, 1.}) {
            if (id == Loop && n == .5) continue;
            const double plain = controller->normalizedParamToPlain(id, n);
            REQUIRE(std::isfinite(plain));
            REQUIRE(std::abs(controller->plainParamToNormalized(id, plain) - n) < 1e-6);
        }
    }
    REQUIRE(controller->normalizedParamToPlain(Level, .7) == 0);
    REQUIRE(std::abs(controller->normalizedParamToPlain(Level, .35) + 6.0206) < .0001);
    REQUIRE(controller->normalizedParamToPlain(Time, .25) == .5);
    REQUIRE(controller->normalizedParamToPlain(Time, .75) == 2);
    REQUIRE(controller->normalizedParamToPlain(Sensitivity, .5) == 1);
    REQUIRE(controller->normalizedParamToPlain(Sensitivity, .25) == .25);
    REQUIRE(controller->normalizedParamToPlain(Drift, .5) == 12.5);
    String128 text{};
    double value = 1;
    REQUIRE(controller->getParamStringByValue(Level, 0, text) == kResultOk);
    REQUIRE(std::basic_string_view<TChar>(text) == STR16("Mute"));
    REQUIRE(controller->getParamValueByString(Level, text, value) == kResultOk && value == 0);
}

void flushAndStop(IComponent* instance, IAudioProcessor* processor, IEditController* controller) {
    restore(instance, compact(0));
    ParameterChanges changes;
    point(changes, Mode, 0, .61);
    point(changes, Time, 0, .25);
    point(changes, Width, 0, std::numeric_limits<double>::quiet_NaN());
    point(changes, HostParameters + 1, 0, .8);
    ProcessData flush;
    flush.inputParameterChanges = &changes;
    REQUIRE(processor->process(flush) == kResultOk);
    REQUIRE(controller->getParamNormalized(Mode) == .5);
    REQUIRE(controller->getParamNormalized(Time) == .25);
    REQUIRE(controller->getParamNormalized(Width) == Initial[Width]);
    const auto before = state(instance);

    EventList notes;
    event(notes, true, 0, 60, 44);
    Buffer audio;
    audio.play(processor, block, &notes);
    REQUIRE(std::any_of(audio.left, audio.left + block, [](float v) { return v != 0; }));
    REQUIRE(processor->setProcessing(false) == kResultOk);
    REQUIRE(processor->setProcessing(true) == kResultOk);
    REQUIRE(before == state(instance));
    audio.play(processor, block);
    for (auto* channel : audio.channels) for (int j = 0; j < block; ++j) REQUIRE(channel[j] == 0);
}

void compare(IAudioProcessor* processor, const Patch& patch, double rate) {
    auto owner = std::make_unique<Engine>();
    auto& reference = *owner;
    reference.reset(rate);
    reference.setPatch(patch);
    const int key = int(std::round(patch.root));
    EventList notes;
    event(notes, true, 83, key, 4);
    event(notes, true, 133, key + 1, 7);
    event(notes, false, 310, key, 4);
    event(notes, false, 370, key + 1, 7);
    ParameterChanges changes;
    point(changes, Width, 155, .875);
    point(changes, Width, 156, .25);
    point(changes, Mode, 131, .5);
    point(changes, Mode, 300, 1.);
    Buffer audio;
    audio.play(processor, block, &notes, &changes);
    float peak = 0;
    for (int i = 0; i < block; ++i) {
        if (i <= 155) reference.set(Width, float(.5 + .375 * (i + 1) / 156.));
        if (i == 156) reference.set(Width, .25f);
        if (i == 131) reference.set(Mode, .5f);
        if (i == 300) reference.set(Mode, 1);
        if (i == 83) reference.on(key, 1, 4);
        if (i == 133) reference.on(key + 1, 1, 7);
        if (i == 310) reference.off(key, 4);
        if (i == 370) reference.off(key + 1, 7);
        float l = 0, r = 0;
        reference.render(&l, &r, 1);
        REQUIRE(std::abs(audio.left[i] - l) < .00001f && std::abs(audio.right[i] - r) < .00001f);
        if (i < 83) REQUIRE(audio.left[i] == 0 && audio.right[i] == 0);
        peak = std::max(peak, std::max(std::abs(l), std::abs(r)));
    }
    REQUIRE(peak > .00001f);
    // The second voice is sustained and ends at its own note-off, even
    // after a mode change. The dry signal must eventually return to zero.
    for (int n = 0; n < rate * .4 + block; n += block) audio.play(processor, block);
    for (auto* channel : audio.channels) for (int j = 0; j < block; ++j) REQUIRE(channel[j] == 0);
}

void performance(IComponent* component, IAudioProcessor* processor, IEditController* controller) {
    using namespace texel::plugin;
    FUnknownPtr<IMidiMapping> mapping(controller);
    FUnknownPtr<INoteExpressionController> notes(controller);
    REQUIRE(mapping && notes);
    ParamID id = 0;
    for (int channel : {0, 15}) {
        REQUIRE(mapping->getMidiControllerAssignment(0, channel, kPitchBend, id) == kResultTrue && id == PitchBend);
        REQUIRE(mapping->getMidiControllerAssignment(0, channel, kAfterTouch, id) == kResultTrue && id == Aftertouch);
        REQUIRE(mapping->getMidiControllerAssignment(0, channel, kCtrlModWheel, id) == kResultTrue && id == ModWheel);
        REQUIRE(mapping->getMidiControllerAssignment(0, channel, kCtrlSustainOnOff, id) == kResultTrue && id == Damper);
        REQUIRE(notes->getNoteExpressionCount(0, channel) == 2);
        for (int i : {0, 1}) {
            NoteExpressionTypeInfo info{};
            REQUIRE(notes->getNoteExpressionInfo(0, channel, i, info) == kResultTrue);
            REQUIRE(info.typeId == (i ? kExpressionTypeID : kTuningTypeID));
            auto range = info.valueDesc;
            for (double n : {range.minimum, range.defaultValue, range.maximum}) {
                String128 text{};
                double result = -1;
                REQUIRE(notes->getNoteExpressionStringByValue(0, channel, info.typeId, n, text) == kResultTrue);
                REQUIRE(notes->getNoteExpressionValueByString(0, channel, info.typeId, text, result) == kResultTrue);
                REQUIRE(std::abs(result-n) < 1e-6);
            }
        }
    }
    REQUIRE(mapping->getMidiControllerAssignment(1, 0, kPitchBend, id) != kResultTrue);
    REQUIRE(mapping->getMidiControllerAssignment(0, 16, kPitchBend, id) != kResultTrue);
    REQUIRE(mapping->getMidiControllerAssignment(0, 0, kCtrlVolume, id) != kResultTrue);
    REQUIRE(notes->getNoteExpressionCount(1, 0) == 0);

    restore(component, compact(2));
    const auto saved = state(component);
    auto ref = std::make_unique<Engine>();
    ref->reset(48000);
    ref->setPatch(compact(2));
    ParameterChanges changes;
    point(changes, PitchBend, 0, .75);
    point(changes, ModWheel, 0, .45);
    point(changes, Damper, 13, 1);
    point(changes, Aftertouch, 0, .125);
    EventList events;
    event(events, true, 8, 60, 31);
    event(events, true, 29, 67, 32);
    Event tuning{};
    tuning.type = Event::kNoteExpressionValueEvent;
    tuning.sampleOffset = 67;
    tuning.noteExpressionValue = {kTuningTypeID, 32, .55};
    REQUIRE(events.addEvent(tuning) == kResultOk);
    Event touch{};
    touch.type = Event::kPolyPressureEvent;
    touch.sampleOffset = 97;
    touch.polyPressure = {0, 60, .65f, 31};
    REQUIRE(events.addEvent(touch) == kResultOk);
    event(events, false, 197, 60, 31);
    event(events, false, 318, 67, 32);
    ref->bend(1);
    ref->wheel(.45f);
    ref->pressure(.125f);
    Buffer buffer;
    for (int n = 0; n < 64; ++n) {
        if (n == 32) {
            REQUIRE(state(component) == saved);
            REQUIRE(controller->getParamNormalized(Damper) == 1);
            changes.clearQueue();
            point(changes, Damper, 51, 0);
        }
        buffer.play(processor, block, n == 0 ? &events : nullptr, n == 0 || n == 32 ? &changes : nullptr);
        if (!n) REQUIRE(buffer.silence == 0);
        if (n == 63) REQUIRE(buffer.silence == 3);
        for (int i = 0; i < block; ++i) {
            if (n == 0) {
                if (i == 8) ref->on(60, 1, 31);
                if (i == 13) ref->pedal(true);
                if (i == 29) ref->on(67, 1, 32);
                if (i == 67) ref->bend(12, 32);
                if (i == 97) ref->pressure(.65f, 31);
                if (i == 197) ref->off(60, 31);
                if (i == 318) ref->off(67, 32);
            }
            if (n == 32 && i == 51) ref->pedal(false);
            float l, r;
            ref->render(&l, &r, 1);
            REQUIRE(std::abs(l-buffer.left[i]) < 1e-6 && std::abs(r-buffer.right[i]) < 1e-6);
        }
        if (n == 31) REQUIRE(ref->active());
    }
    REQUIRE(!ref->active());
    REQUIRE(state(component) == saved);
    restore(component, compact(2));
    for (int i = Parameters; i < HostParameters; ++i) REQUIRE(controller->getParamNormalized(i) == initial(i));
    buffer.play(processor, block);
    for (auto side : buffer.channels) for (int i = 0; i < block; ++i) REQUIRE(side[i] == 0);
    REQUIRE(buffer.silence == 3);

    // Enabled processing cannot produce sound until a key excites it.
    auto filtered = compact(2);
    filtered.extended = true;
    filtered.params[Cutoff] = .8f;
    filtered.params[Drive] = .8f;
    restore(component, filtered);
    buffer.play(processor, block);
    REQUIRE(buffer.silence == 3);
    restore(component, compact(2));

    // Automating a performance control promotes an old model to TXL2.
    ParameterChanges extra;
    point(extra, Damping, 31, .875);
    point(extra, Space, 78, .375);
    buffer.play(processor, block, nullptr, &extra);
    auto state2 = state(component);
    Patch extended{};
    REQUIRE(texel::plugin::factoryIndex(state2.data(), unsigned(state2.size())) == 2);
    REQUIRE(state2.size() == ExtendedBytes && decode(extended, state2.data(), unsigned(state2.size())));
    REQUIRE(extended.params[Damping] == .875f && extended.params[Space] == .375f);
    restore(component, compact(0));
    MemoryStream input(state2.data(), state2.size());
    REQUIRE(component->setState(&input) == kResultOk && state(component) == state2);
    REQUIRE(controller->getParamNormalized(Space) == .375);
    std::cout << "Host mappings, per-note expression, damper release, and TXL2 promotion passed.\n";
}

void recallWhilePlaying(IComponent* instance, IAudioProcessor* processor) {
    std::atomic<bool> done{false}, success{true};
    unsigned blocks = 0;
    std::thread audio([&] {
        try {
            Buffer buffer;
            EventList notes;
            event(notes, true, 0, 60, 12);
            event(notes, false, 250, 60, 12);
            ParameterChanges changes;
            point(changes, Width, 0, 1);
            do {
                buffer.play(processor, block, &notes, &changes);
                ++blocks;
            } while (!done.load() || blocks < 16);
        } catch (...) { success.store(false); }
    });
    try {
        for (int i = 0; i < FactoryCount; ++i) recall(instance, i, true);
    } catch (...) {
        done.store(true);
        audio.join();
        throw;
    }
    done.store(true);
    audio.join();
    REQUIRE(success.load());
    std::cout << "Recalled " << FactoryCount << " patches while processing " << blocks << " blocks.\n";
}

void writeRender(const char* path, IAudioProcessor* processor, const Patch& patch, bool program) {
    std::vector<float> output;
    EventList first;
    event(first, true, 0, int(std::round(patch.root)), 1);
    Buffer audio;
    const int frames = program ? 48000 * 5 : 48000;
    for (int i = 0; i < frames; i += block) {
        const int count = std::min(block, frames - i);
        EventList more;
        if (program) {
            const int key = int(patch.root);
            const int high = key > 123 ? key - 4 : key + 4;
            const auto note = [&](int at, bool on, int pitch, int id, float velocity = 1.f) {
                if (at < i || at >= i + count) return;
                Event e{};
                e.sampleOffset = at - i;
                if(on) {
                    e.type = Event::kNoteOnEvent;
                    e.noteOn.pitch = int16(pitch); e.noteOn.velocity = velocity; e.noteOn.noteId = id;
                } else {
                    e.type = Event::kNoteOffEvent;
                    e.noteOff.pitch = int16(pitch); e.noteOff.noteId = id;
                }
                REQUIRE(more.addEvent(e) == kResultOk);
            };
            note(55003,false,key,1);
            note(64071,true,high,2,.57f);
            note(89305,true,key,3,.81f);
            note(109027,false,high,2);
            note(158027,false,key,3);
        }
        audio.play(processor,count,i ? (program ? &more : nullptr) : &first);
        for (int j = 0; j < count; ++j) {
            output.push_back(audio.left[j]);
            output.push_back(audio.right[j]);
        }
    }
    auto* file = std::fopen(path, "wbx");
    REQUIRE(file);
    const size_t n = std::fwrite(output.data(), sizeof(float), output.size(), file);
    const int result = std::fclose(file);
    REQUIRE(n == output.size() && result == 0);
}

void loadPreset(const char* path, FUID id, IComponent* component, IEditController* controller) {
    std::ifstream file(path, std::ios::binary | std::ios::ate);
    const auto length = file.tellg();
    REQUIRE(length >= 76 && length <= ProgramData::Limit + 76);
    std::vector<char> bytes(static_cast<size_t>(length));
    file.seekg(0);
    REQUIRE(file.read(bytes.data(), length));
    MemoryStream input(bytes.data(), bytes.size());
    REQUIRE(PresetFile::loadPreset(&input, id, component, controller));
    const auto saved = state(component);
    if (binary::word(saved.data()) != ProgramData::Magic) return;
    // Reject inconsistent sizes and invalid control values even with a
    // recomputed checksum, without dropping the selected performance.
    for (int field : {8,20,32,36,40,112,256}) {
        auto bad=saved;
        binary::put(bad.data()+field,0xffffffff);
        binary::put(bad.data()+bad.size()-4,binary::checksum(bad.data(),unsigned(bad.size())));
        MemoryStream stream(bad.data(),bad.size());
        REQUIRE(component->setState(&stream)!=kResultOk);
        REQUIRE(state(component)==saved);
    }
    MemoryStream again;
    REQUIRE(PresetFile::savePreset(&again,id,component,controller));
    restore(component,compact(0));
    REQUIRE(PresetFile::loadPreset(&again,id,component,controller));
    REQUIRE(state(component)==saved);
}

void check(int argc, char** argv) {
    if (argc < 2) throw std::runtime_error("Use texel-check BUNDLE [--editor] [--preset FILE] [--render NEW.f32]");
    const char* input = nullptr;
    const char* output = nullptr;
    bool editor = false;
    for (int i = 2; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "--preset" && i + 1 < argc) input = argv[++i];
        else if (arg == "--render" && i + 1 < argc) output = argv[++i];
        else if (arg == "--editor") editor = true;
        else throw std::runtime_error("Check texel-check arguments.");
    }

    std::string error;
    auto module = VST3::Hosting::Module::create(argv[1], error);
    if (!module) throw std::runtime_error(error);
    const auto& provider = module->getFactory();
    const auto classes = provider.classInfos();
    REQUIRE(provider.info().vendor() == "TuneBuild" && classes.size() == 1);
    REQUIRE(classes[0].name() == "Texel");
    const auto id = classes[0].ID();
    REQUIRE(id.toString() == "544558454C314A7D996C8D734EC251A3");
    const FUID fuid = FUID::fromTUID(id.data());
    HostApplication host;
    auto component = provider.createInstance<IComponent>(id);
    REQUIRE(component && component->initialize(&host) == kResultOk);
    FUnknownPtr<IAudioProcessor> processor(component);
    FUnknownPtr<IEditController> controller(component);
    REQUIRE(processor && controller);
    REQUIRE(controller->getParameterCount() == HostParameters);
    REQUIRE(component->getBusCount(kAudio, kOutput) == 1 && component->getBusCount(kAudio, kInput) == 0);
    REQUIRE(component->activateBus(kAudio, kOutput, 0, true) == kResultOk);
    REQUIRE(component->activateBus(kEvent, kInput, 0, true) == kResultOk);
    REQUIRE(processor->canProcessSampleSize(kSample64) != kResultOk);
    for (int i = 0; i < HostParameters; ++i) {
        ParameterInfo info;
        REQUIRE(controller->getParameterInfo(i, info) == kResultOk && int(info.id) == i);
        REQUIRE((info.flags & ParameterInfo::kCanAutomate) != 0);
        REQUIRE(std::abs(info.defaultNormalizedValue - initial(i)) < 1e-6);
        REQUIRE(std::abs(controller->getParamNormalized(i) - initial(i)) < 1e-6);
    }
    controllerValues(controller);
    badState(component);
    for (int i = 0; i < FactoryCount; ++i) recall(component, i);
    recall(component, PatchCount - 1);
    checkDetails(component);
    MemoryStream preset;
    REQUIRE(PresetFile::savePreset(&preset, fuid, component, controller));
    const auto saved = state(component);
    restore(component, compact(0));
    REQUIRE(PresetFile::loadPreset(&preset, fuid, component, controller));
    REQUIRE(saved == state(component));

    auto begin = [&](double rate) {
        ProcessSetup setup{kRealtime, kSample32, block, rate};
        REQUIRE(processor->setupProcessing(setup) == kResultOk);
        REQUIRE(component->setActive(true) == kResultOk);
        REQUIRE(processor->setProcessing(true) == kResultOk);
    };
    auto end = [&] {
        REQUIRE(processor->setProcessing(false) == kResultOk);
        REQUIRE(component->setActive(false) == kResultOk);
    };
    for (double rate : {0., 7999., 384001., std::numeric_limits<double>::infinity()}) {
        ProcessSetup invalid{kRealtime, kSample32, block, rate};
        REQUIRE(processor->setupProcessing(invalid) != kResultOk);
    }
    for (double rate : {44100., 48000., 96000.}) {
        restore(component, compact(2));
        begin(rate);
        compare(processor, compact(2), rate);
        REQUIRE(controller->getParamNormalized(Mode) == 1 && controller->getParamNormalized(Width) == .25);
        const auto bytes = state(component);
        Patch patch{};
        REQUIRE(decode(patch, bytes.data(), PatchBytes) && patch.params[Width] == .25f && patch.params[Mode] == 1);
        end();
    }
    begin(48000);
    flushAndStop(component, processor, controller);
    performance(component, processor, controller);
    recallWhilePlaying(component, processor);
    restore(component, compact(0));
    if (input) loadPreset(input, fuid, component, controller);
    if (output) {
        auto bytes = state(component);
        Patch patch{};
        Detail extra;
        const bool program = binary::word(bytes.data()) == ProgramData::Magic;
        if (program) patch.root = float(binary::word(bytes.data()+24));
        else REQUIRE(decode(patch, bytes.data(), unsigned(bytes.size()), &extra));
        writeRender(output,processor,patch,program);
    }
    if (editor) {
#ifdef __APPLE__
        restore(component, compact(0));
        checkPanel(controller, processor);
#else
        throw std::runtime_error("The WebKit panel requires macOS.");
#endif
    }
    end();
    REQUIRE(component->terminate() == kResultOk);
    std::cout << "Texel passed MIDI, automation, preset recall, and invalid state tests at 44.1, 48, and 96 kHz.\n";
}
} // namespace

int main(int argc, char** argv) {
    try { check(argc, argv); }
    catch (const std::exception& e) {
        std::cerr << "Texel check failed at " << e.what() << '\n';
        return 1;
    }
    return 0;
}
