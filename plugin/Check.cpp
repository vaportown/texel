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

using namespace Steinberg;
using namespace Steinberg::Vst;
using namespace texel;
using texel::plugin::Bytes;

#ifdef __APPLE__
void checkPanel(IEditController* controller, IAudioProcessor* processor);
#endif

namespace {
#define REQUIRE(x) do { if (!(x)) throw std::runtime_error(#x); } while (0)

Bytes state(IComponent* instance) {
    MemoryStream saved;
    REQUIRE(instance->getState(&saved) == kResultOk);
    REQUIRE(saved.getSize() == PatchBytes);
    Bytes bytes{};
    std::memcpy(bytes.data(), saved.getData(), bytes.size());
    Patch patch{};
    REQUIRE(decode(patch, bytes.data(), bytes.size()));
    return bytes;
}

void restore(IComponent* instance, const Patch& patch) {
    Bytes bytes{};
    encode(patch, bytes.data());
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
    auto invalid = factory(1);
    invalid.params[Mode] = .25f;
    encode(invalid, corrupted.data());
    reject(corrupted.data(), PatchBytes);
    invalid = factory(2);
    invalid.weights[17] = std::numeric_limits<float>::quiet_NaN();
    encode(invalid, corrupted.data());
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
        for (auto* channel : channels)
            for (int j = 0; j < n; ++j) REQUIRE(std::abs(channel[j]) <= 1);
    }
};

void controllerValues(IEditController* controller) {
    REQUIRE(controller->setParamNormalized(Parameters, .5) != kResultOk);
    REQUIRE(controller->setParamNormalized(Time, std::numeric_limits<double>::quiet_NaN()) != kResultOk);
    REQUIRE(controller->getParamNormalized(Time) == Initial[Time]);
    for (int id = 0; id < Parameters; ++id) {
        for (double n : {0., .5, 1.}) {
            const double plain = controller->normalizedParamToPlain(id, n);
            REQUIRE(std::isfinite(plain));
            REQUIRE(std::abs(controller->plainParamToNormalized(id, plain) - n) < 1e-6);
        }
    }
    REQUIRE(controller->normalizedParamToPlain(Level, .7) == 0);
    REQUIRE(std::abs(controller->normalizedParamToPlain(Level, .35) + 6.0206) < .0001);
    REQUIRE(controller->normalizedParamToPlain(Time, .25) == .5);
    REQUIRE(controller->normalizedParamToPlain(Time, .75) == 2);
    String128 text{};
    double value = 1;
    REQUIRE(controller->getParamStringByValue(Level, 0, text) == kResultOk);
    REQUIRE(std::basic_string_view<TChar>(text) == STR16("Mute"));
    REQUIRE(controller->getParamValueByString(Level, text, value) == kResultOk && value == 0);
}

void flushAndStop(IComponent* instance, IAudioProcessor* processor, IEditController* controller) {
    restore(instance, factory(0));
    ParameterChanges changes;
    point(changes, Mode, 0, .61);
    point(changes, Time, 0, .25);
    point(changes, Width, 0, std::numeric_limits<double>::quiet_NaN());
    point(changes, Parameters + 1, 0, .8);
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
    Engine reference;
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
        for (int i = 0; i < 48; ++i) {
            auto patch = factory(i % FactoryCount);
            Bytes bytes{};
            encode(patch, bytes.data());
            MemoryStream input(bytes.data(), bytes.size());
            REQUIRE(instance->setState(&input) == kResultOk);
            const auto saved = state(instance);
            Patch read{};
            REQUIRE(decode(read, saved.data(), PatchBytes));
            REQUIRE(texel::plugin::factoryIndex(read) == i % FactoryCount);
        }
    } catch (...) {
        done.store(true);
        audio.join();
        throw;
    }
    done.store(true);
    audio.join();
    REQUIRE(success.load());
    std::cout << "Recalled 48 patches while processing " << blocks << " blocks.\n";
}

void writeRender(const char* path, IAudioProcessor* processor, const Patch& patch) {
    std::vector<float> output;
    EventList first;
    event(first, true, 0, int(std::round(patch.root)), 1);
    Buffer audio;
    for (int i = 0; i < 48000; i += block) {
        const int count = std::min(block, 48000 - i);
        audio.play(processor, count, i ? nullptr : &first);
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
    REQUIRE(length >= 76 && length <= 1024 * 1024);
    std::vector<char> bytes(static_cast<size_t>(length));
    file.seekg(0);
    REQUIRE(file.read(bytes.data(), length));
    MemoryStream input(bytes.data(), bytes.size());
    REQUIRE(PresetFile::loadPreset(&input, id, component, controller));
    state(component);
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
    REQUIRE(controller->getParameterCount() == Parameters);
    REQUIRE(component->getBusCount(kAudio, kOutput) == 1 && component->getBusCount(kAudio, kInput) == 0);
    REQUIRE(component->activateBus(kAudio, kOutput, 0, true) == kResultOk);
    REQUIRE(component->activateBus(kEvent, kInput, 0, true) == kResultOk);
    REQUIRE(processor->canProcessSampleSize(kSample64) != kResultOk);
    for (int i = 0; i < Parameters; ++i) {
        ParameterInfo info;
        REQUIRE(controller->getParameterInfo(i, info) == kResultOk && int(info.id) == i);
        REQUIRE((info.flags & ParameterInfo::kCanAutomate) != 0);
        REQUIRE(std::abs(info.defaultNormalizedValue - Initial[i]) < 1e-6);
        REQUIRE(std::abs(controller->getParamNormalized(i) - Initial[i]) < 1e-6);
    }
    controllerValues(controller);
    badState(component);
    for (int i = 0; i < FactoryCount; ++i) restore(component, factory(i));
    MemoryStream preset;
    REQUIRE(PresetFile::savePreset(&preset, fuid, component, controller));
    const auto saved = state(component);
    restore(component, factory(0));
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
        restore(component, factory(2));
        begin(rate);
        compare(processor, factory(2), rate);
        REQUIRE(controller->getParamNormalized(Mode) == 1 && controller->getParamNormalized(Width) == .25);
        const auto bytes = state(component);
        Patch patch{};
        REQUIRE(decode(patch, bytes.data(), PatchBytes) && patch.params[Width] == .25f && patch.params[Mode] == 1);
        end();
    }
    begin(48000);
    flushAndStop(component, processor, controller);
    recallWhilePlaying(component, processor);
    restore(component, factory(0));
    if (input) loadPreset(input, fuid, component, controller);
    if (output) {
        auto bytes = state(component);
        Patch patch{};
        REQUIRE(decode(patch, bytes.data(), PatchBytes));
        writeRender(output, processor, patch);
    }
    if (editor) {
#ifdef __APPLE__
        restore(component, factory(0));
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
