// SPDX-License-Identifier: MIT
#pragma once
#include "Texel.h"
#include "Factory.h"
#include "pluginterfaces/base/ibstream.h"
#include <array>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <limits>

namespace texel::plugin {

using Bytes = std::array<unsigned char, PatchBytes>;

static_assert(PatchBytes < std::numeric_limits<Steinberg::int32>::max());

inline bool transfer(Steinberg::IBStream* stream, Bytes& buffer, bool writing) {
    if (!stream) return false;
    Steinberg::int32 left = PatchBytes;
    auto* p = buffer.data();
    while (left) {
        Steinberg::int32 n = 0;
        const auto status = writing ? stream->write(p, left, &n) : stream->read(p, left, &n);
        if (status != Steinberg::kResultOk || n <= 0 || n > left) return false;
        p += n;
        left -= n;
    }
    if (!writing) {
        unsigned char extra;
        Steinberg::int32 n = 0;
        stream->read(&extra, 1, &n);
        if (n != 0) return false;
    }
    return true;
}

// Compare canonical component bytes, ignoring the host's automatable values.
// A user patch can have the same name as a factory patch.
inline int factoryIndex(const Patch& patch) {
    Bytes source{}, candidate{};
    encode(patch, source.data());
    for (int i = 0; i < FactoryCount; ++i) {
        auto copy = factory(i);
        std::memcpy(copy.params, patch.params, sizeof(copy.params));
        encode(copy, candidate.data());
        if (source == candidate) return i;
    }
    return -1;
}

struct Selection {
    Patch patch{};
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
        slots[writer] = s;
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
