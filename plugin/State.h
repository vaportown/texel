// SPDX-License-Identifier: MIT
#pragma once
#include "Texel.h"
#include "Performance.h"
#include "Factory.h"
#include "pluginterfaces/base/ibstream.h"
#include <array>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <limits>

namespace texel::plugin {

using Bytes = std::array<unsigned char, PatchBytes>;

using StateBuffer = std::array<unsigned char, MaxPatchBytes>;
static_assert(MaxPatchBytes < std::numeric_limits<Steinberg::int32>::max());

inline bool transfer(Steinberg::IBStream* stream, unsigned char* p, Steinberg::int32 left, bool writing) {
    if (!stream) return false;
    while (left) {
        Steinberg::int32 n = 0;
        const auto status = writing ? stream->write(p, left, &n) : stream->read(p, left, &n);
        if (status != Steinberg::kResultOk || n <= 0 || n > left) return false;
        p += n;
        left -= n;
    }
    return true;
}

inline unsigned readState(Steinberg::IBStream* stream, StateBuffer& buffer, std::vector<unsigned char>& program) {
    if (!transfer(stream, buffer.data(), 8, false)) return 0;
    const auto size = binary::word(buffer.data() + 4);
    if (binary::word(buffer.data()) == ProgramData::Magic) {
        if (size < ProgramData::Header + 4 || size > ProgramData::Limit) return 0;
        program.resize(size);
        std::copy_n(buffer.data(), 8, program.data());
        if (!transfer(stream,program.data()+8,Steinberg::int32(size-8),false)) return 0;
    } else if (size < PatchBytes || size > buffer.size() ||
        !transfer(stream, buffer.data() + 8, Steinberg::int32(size - 8), false)) return 0;
    unsigned char extra;
    Steinberg::int32 n = 0;
    stream->read(&extra, 1, &n);
    return n == 0 ? size : 0;
}

// Compare validated states, omitting both control banks and the CRC.
// A host can promote a compact program to TXL2 by automating a control.
// All curves, including phases and band boundaries, must match.
inline int factoryIndex(const unsigned char* state, unsigned size) {
    if (size >= ProgramData::Header + 4 && binary::word(state) == ProgramData::Magic) {
        // The 36 host parameters can change independently of the program.
        for (int i = PatchCount; i < FactoryCount; ++i) {
            const auto& p = programs[i];
            if (size == p.size && !std::memcmp(state, p.bytes(), 112) &&
                !std::memcmp(state + ProgramData::Header, p.bytes() + ProgramData::Header,
                             size - ProgramData::Header - 4)) return i;
        }
        return -1;
    }
    const unsigned extra = size > ExtendedBytes ? size - ExtendedBytes : 0;
    for (int i = 0; i < PatchCount; ++i) {
        const Program& p = programs[i];
        if (extra != (p.size > ExtendedBytes ? p.size - ExtendedBytes : 0)) continue;
        const auto* other = p.bytes();
        if (!std::memcmp(state + 8, other + 8, 56 - 8) &&
            !std::memcmp(state + 88, other + 88, PatchBytes - 4 - 88) &&
            (!extra || !std::memcmp(state + ExtendedBytes - 4, other + ExtendedBytes - 4, extra))) return i;
    }
    return -1;
}

struct Selection {
    Patch patch{};
    Detail detail{};
    std::shared_ptr<Prepared> program;
    uint32_t generation = 0;
};

// VST calls setState on the UI thread, even during playback. Each thread
// exclusively owns a slot. Exchanging the third slot transfers ownership.
// The producer may replace an unread patch, but never the patch in use.
class PatchMailbox {
    static constexpr unsigned ready = 4;
    Selection slots[3];
    unsigned writer = 0;
    std::atomic<unsigned> offered{1};
    unsigned reader = 2;

public:
    void publish(const Selection& s) {
        // Acquire and release references on the control thread only.
        slots[writer].program = s.program;
        slots[writer].patch = s.patch;
        slots[writer].detail.assign(s.detail);
        slots[writer].generation = s.generation;
        writer = offered.exchange(writer | ready, std::memory_order_acq_rel) & ~ready;
    }

    const Selection* take() {
        if (!(offered.load(std::memory_order_acquire) & ready)) return nullptr;
        reader = offered.exchange(reader, std::memory_order_acq_rel) & ~ready;
        return &slots[reader];
    }
};

// The audio thread can finish an automation ramp during preset recall.
// Tagging display values prevents that old ramp from changing the new state.
using Tagged = uint64_t;
static_assert(std::atomic<Tagged>::is_always_lock_free && std::atomic<unsigned>::is_always_lock_free);

inline Tagged tag(uint32_t generation, float value) {
    uint32_t bits;
    std::memcpy(&bits, &value, sizeof(bits));
    return (Tagged(generation) << 32) | bits;
}

inline float valueOf(Tagged value) {
    const auto bits = uint32_t(value);
    float v;
    std::memcpy(&v, &bits, sizeof(v));
    return v;
}

} // namespace texel::plugin
