// SPDX-License-Identifier: MIT
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#include "pluginterfaces/base/funknownimpl.h"
#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "public.sdk/source/common/memorystream.h"
#include "State.h"
#include <cmath>
#include <iostream>
#include <stdexcept>

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {
#define REQUIRE(x) do { if (!(x)) throw std::runtime_error(#x); } while (0)

struct Handler : U::Implements<U::Directly<IComponentHandler>> {
    int starts = 0, changes = 0, ends = 0, restarts = 0;
    bool valid = true;

    tresult PLUGIN_API beginEdit(ParamID id) override {
        valid &= id == texel::Color && starts == ends;
        ++starts;
        return kResultOk;
    }
    tresult PLUGIN_API performEdit(ParamID id, double value) override {
        valid &= id == texel::Color && starts == ends + 1 && value == .75;
        ++changes;
        return kResultOk;
    }
    tresult PLUGIN_API endEdit(ParamID id) override {
        valid &= id == texel::Color && starts == ends + 1;
        ++ends;
        return kResultOk;
    }
    tresult PLUGIN_API restartComponent(int32 flags) override {
        if (flags & kParamValuesChanged) ++restarts;
        return kResultOk;
    }
};

template<class Predicate>
void waitFor(Predicate done, const char* reason) {
    const auto limit = NSProcessInfo.processInfo.systemUptime + 12;
    while (!done()) {
        if (NSProcessInfo.processInfo.systemUptime >= limit) throw std::runtime_error(reason);
        [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
    }
}

bool js(WKWebView* page, NSString* script) {
    __block bool finished = false, success = false;
    [page evaluateJavaScript:script completionHandler:^(id result, NSError* error) {
        if (error) std::cerr << error.localizedDescription.UTF8String << '\n';
        success = !error && [result isKindOfClass:NSNumber.class] && [result boolValue];
        finished = true;
    }];
    waitFor(^bool { return finished; }, "WebKit script timed out");
    return success;
}

double peak(IAudioProcessor* processor) {
    float left[500]{}, right[500]{};
    float* channels[2]{left, right};
    AudioBusBuffers audio;
    audio.channelBuffers32 = channels;
    audio.numChannels = 2;
    ProcessData data;
    data.numSamples = 500;
    data.outputs = &audio;
    data.numOutputs = 1;
    REQUIRE(processor->process(data) == kResultOk);
    float level = 0;
    for (const auto* samples : channels)
        for (int i = 0; i < 500; ++i) level = std::max(level, std::abs(samples[i]));
    return level;
}
} // namespace

void checkPanel(IEditController* controller, IAudioProcessor* processor) {
    @autoreleasepool {
        NSApplication* app = NSApplication.sharedApplication;
        if (app.activationPolicy != NSApplicationActivationPolicyProhibited)
            [app setActivationPolicy:NSApplicationActivationPolicyProhibited];
        REQUIRE(app.activationPolicy == NSApplicationActivationPolicyProhibited);
        const auto listener = owned(new Handler);
        REQUIRE(controller->setComponentHandler(listener) == kResultOk);
        auto view = owned(controller->createView(ViewType::kEditor));
        REQUIRE(view && view->isPlatformTypeSupported(kPlatformTypeNSView) == kResultOk);
        ViewRect size;
        REQUIRE(view->getSize(&size) == kResultOk && size.getWidth() == 820 && size.getHeight() == 490);
        NSView* parent = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, size.getWidth(), size.getHeight())];
        REQUIRE(!parent.window && view->attached((__bridge void*)parent, kPlatformTypeNSView) == kResultOk);
        REQUIRE(parent.subviews.count == 1);
        auto* page = (WKWebView*)parent.subviews.firstObject;
        REQUIRE([page isKindOfClass:WKWebView.class] && !page.configuration.websiteDataStore.persistent);
        waitFor([&] {
            return !page.loading && js(page,
                @"!!document.querySelector('texel-editor')?.shadowRoot?.querySelector('input[data-id=\"2\"]')");
        }, "Texel editor did not load");
        // A host restore must treat the patch name as text, even when it
        // contains quotes or markup. Test a controller update in the same tick.
        auto patch = texel::factory(0);
        std::strcpy(patch.name, "A'\"<b>name</b>&B");
        texel::plugin::Bytes bytes;
        texel::encode(patch, bytes.data());
        MemoryStream stream(bytes.data(), bytes.size());
        FUnknownPtr<IComponent> component(controller);
        REQUIRE(component && component->setState(&stream) == kResultOk);
        REQUIRE(controller->setParamNormalized(texel::Color, .25) == kResultOk);
        waitFor([&] {
            return js(page, @"(() => { const root=document.querySelector('texel-editor').shadowRoot;"
                             "const option=root.querySelector('select').selectedOptions[0];"
                             "return option?.value==='-1' && option.textContent===`A'\"<b>name</b>&B` && "
                             "root.querySelector('input[data-id=\"2\"]').valueAsNumber===.25 })()");
        }, "Imported patch or host parameter did not reach the editor");
        REQUIRE(js(page,
            @"(() => { const el=document.querySelector('texel-editor'), root=el.shadowRoot;"
             "const input=root.querySelector('input[data-id=\"2\"]');"
             "const bank=root.querySelector('select'), key=root.querySelector('[data-key=\"60\"]');"
             "if(!bank || !key || !input.offsetWidth || document.body.scrollWidth>820 || "
             "document.body.scrollHeight>490) return false;"
             "const update=el.update.bind(el); el.update=s=>{window.texelDisplay=s;update(s)};"
             "input.valueAsNumber=Number(input.min)+.75*(Number(input.max)-Number(input.min));"
             "input.dispatchEvent(new Event('input',{bubbles:true}));"
             "input.dispatchEvent(new Event('change',{bubbles:true})); return true })()"));
        waitFor([&] { return listener->ends >= 1; }, "No editor gesture");
        REQUIRE(listener->valid && listener->starts == listener->ends && listener->changes > 0);
        REQUIRE(controller->getParamNormalized(texel::Color) == .75);
        REQUIRE(js(page,
            @"(() => { const send=x=>window.webkit.messageHandlers.texel.postMessage(x);"
             "send([2, -1, 1]);send([2, true, 1]);send([2, '1', 1]);send([8, 10000, 1]);"
             "send([9, 999, 1]);send([2, .1]);send([2.5, .5, 1]);"
             "const s=document.querySelector('texel-editor').shadowRoot.querySelector('select');"
             "const o=Array.from(s.options).find(x=>x.textContent.includes('Reed'));"
             "if (!o) return false; s.value=o.value; s.dispatchEvent(new Event('change',{bubbles:true}));"
             "return true })()"));
        waitFor([&] { return listener->restarts > 0; }, "No factory change");
        REQUIRE(listener->restarts == 1 && listener->valid);
        waitFor([&] {
            return js(page, @"window.texelDisplay?.factory===2 && window.texelDisplay.envelope.length===257");
        }, "Factory shape did not reach panel");
        REQUIRE(controller->getParamNormalized(texel::Mode) == .5);
        REQUIRE(peak(processor) == 0);
        REQUIRE(js(page, @"document.querySelector('texel-editor').shadowRoot.querySelector('[data-key=\"60\"]')"
                          ".dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); true"));
        waitFor([&] { return peak(processor) > 0; }, "Silent preview key");
        REQUIRE(js(page, @"window.webkit.messageHandlers.texel.postMessage([2,.5,0]); true"));
        const int ends = listener->ends;
        waitFor([&] { return listener->starts > ends; }, "Missing gesture before close");
        REQUIRE(view->removed() == kResultOk && !parent.subviews.count);
        REQUIRE(listener->valid && listener->starts == listener->ends);
        for (int i = 0; i < 30; ++i) peak(processor);
        REQUIRE(peak(processor) == 0);
        REQUIRE(view->attached((__bridge void*)parent, kPlatformTypeNSView) == kResultOk);
        REQUIRE(view->removed() == kResultOk && !parent.subviews.count);
        REQUIRE(controller->setComponentHandler(nullptr) == kResultOk);
        std::cout << "Offscreen panel passed host recall, gesture, preset, preview, detach, and reopen tests.\n";
    }
}
