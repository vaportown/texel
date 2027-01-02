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
#include <vector>

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {
#define REQUIRE(x) do { if (!(x)) throw std::runtime_error(#x); } while (0)

struct Handler : U::Implements<U::Directly<IComponentHandler>> {
    int starts = 0, changes = 0, ends = 0, restarts = 0;
    ParamID expected = texel::Color;
    double expectedValue = .75;
    bool valid = true;

    tresult PLUGIN_API beginEdit(ParamID id) override {
        valid &= id == expected && starts == ends;
        ++starts;
        return kResultOk;
    }
    tresult PLUGIN_API performEdit(ParamID id, double value) override {
        valid &= id == expected && starts == ends + 1 && value == expectedValue;
        ++changes;
        return kResultOk;
    }
    tresult PLUGIN_API endEdit(ParamID id) override {
        valid &= id == expected && starts == ends + 1;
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

// A detached NSView has no system mouse. Send pointer events through the
// same inputs as a click, stubbing only WebKit's physical capture operation.
bool checkDials(WKWebView* page) {
    return js(page, [NSString stringWithUTF8String:R"JS((() => {
        const editor = document.querySelector('texel-editor')
        const root = editor.shadowRoot
        const input = i => root.querySelector('input[data-id="' + i + '"]')
        for (const tab of root.querySelectorAll('[data-page]:not(#page-5)')) {
            tab.click()
            const knobs = root.querySelectorAll('.rack:not([hidden]) .knob canvas')
            if (knobs.length !== 7 || ![...knobs].every(canvas => {
                const rect = canvas.getBoundingClientRect()
                return rect.width > 50 && rect.top > 0 && rect.bottom < innerHeight &&
                    canvas.getContext('2d').getImageData(72,72,1,1).data[3] === 255 &&
                    !canvas.parentElement.querySelector('svg,.disc')
            })) return false
        }
        root.querySelector('[data-page="0"]').click()
        window.stroke = (id, type, pixels = 0) => {
            const control = input(id)
            control.setPointerCapture = () => {}
            control.dispatchEvent(new PointerEvent(type, {
                pointerId: 41, clientX: 200, clientY: 300 - pixels, shiftKey: true,
                button: 0, buttons: 1, bubbles: true, cancelable: true,
            }))
            return true
        }
        window.pointsAt = value => {
            const knob = input(2).parentElement.querySelector('canvas')
            const angle = 1.5 * Math.PI * (value - .5)
            const x = Math.floor(72 + 34 * Math.sin(angle)), y = Math.floor(72 - 34 * Math.cos(angle))
            const [r,g,b,a] = knob.getContext('2d').getImageData(x, y, 1, 1).data
            return editor.values[2] === value && r > 230 && g > 220 && b > 210 && a === 255
        }
        return root.querySelectorAll('.knob canvas').length === 35
    })())JS"]);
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
        texel::Patch patch{};
        REQUIRE(texel::decode(patch, texel::programs[0].bytes(), texel::programs[0].size));
        std::strcpy(patch.name, "A'\"<b>name</b>&B");
        texel::plugin::Bytes bytes;
        REQUIRE(texel::encode(patch, bytes.data(), bytes.size()) == bytes.size());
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
        REQUIRE(checkDials(page) && js(page, @"pointsAt(.25)"));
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
        // Choose a detailed program through the grouped menu. Editing the
        // last control must reach its own host parameter, even though the
        // original browser codes 8-10 also operate the bank and keyboard.
        REQUIRE(js(page, @"(() => { const root=document.querySelector('texel-editor').shadowRoot;"
                          "const bank=root.querySelector('select');"
                          "if (bank.options.length!==73 || bank.querySelectorAll('optgroup').length!==13) return false;"
                          "bank.value='6'; bank.dispatchEvent(new Event('change')); return true })()"));
        waitFor([&] {
            return listener->restarts == 1 && js(page, @"(() => { const el=document.querySelector('texel-editor');"
                "return el.factory===6 && el.map?.tones>0 && el.map.bands>0 && "
                "el.shadowRoot.querySelector('[data-root]')?.dataset.key==='57' })()");
        }, "Detailed program or root key did not reach panel");
        listener->expected = texel::Space;
        REQUIRE(js(page, @"(() => { const root=document.querySelector('texel-editor').shadowRoot;"
                          "root.querySelector('#page-3').click();"
                          "const control=root.querySelector('input[data-id=\"28\"]');"
                          "if (!control.offsetWidth) return false;"
                          "control.value='.75'; control.dispatchEvent(new Event('input')); return true })()"));
        waitFor([&] { return listener->ends == 2; }, "No gesture on the Space page");
        REQUIRE(listener->valid && controller->getParamNormalized(texel::Space) == .75);
        listener->expected = texel::Drift;
        listener->expectedValue = .25;
        REQUIRE(js(page, @"(() => { const root=document.querySelector('texel-editor').shadowRoot;"
                          "root.querySelector('#page-4').click();"
                          "const control=root.querySelector('input[data-id=\"35\"]');"
                          "if (!control.offsetWidth) return false;"
                          "control.value='.25'; control.dispatchEvent(new Event('input')); return true })()"));
        waitFor([&] { return listener->ends == 3; }, "No gesture on the Keys page");
        REQUIRE(listener->valid && controller->getParamNormalized(texel::Drift) == .25);
        listener->expected = texel::Color;
        listener->expectedValue = .75;
        REQUIRE(controller->setParamNormalized(texel::Color, .25) == kResultOk);
        REQUIRE(js(page, @"document.querySelector('texel-editor').page(0); true"));
        waitFor([&] { return js(page, @"pointsAt(.25)"); }, "Host color did not redraw");
        // Two views of one controller can have different pages and pointer
        // ownership. Automation reaches the idle view without echoing an edit.
        auto peer = owned(controller->createView(ViewType::kEditor));
        NSView* sibling = [[NSView alloc] initWithFrame:parent.bounds];
        REQUIRE(peer && peer->attached((__bridge void*)sibling, kPlatformTypeNSView) == kResultOk);
        auto* other = (WKWebView*)sibling.subviews.firstObject;
        waitFor([&] {
            return !other.loading && js(other, @"document.querySelector('texel-editor')?.values?.[2] === .25");
        }, "Second editor did not receive the patch");
        REQUIRE(checkDials(other) && js(other, @"pointsAt(.25)"));
        const auto changes = listener->changes;
        REQUIRE(js(page, @"stroke(2,'pointerdown') && stroke(2,'pointermove',500) && pointsAt(.75)"));
        waitFor([&] {
            return listener->changes == changes + 1 && js(other, @"pointsAt(.75)");
        }, "Drag did not reach the second editor");
        REQUIRE(listener->valid && listener->starts == 4 && listener->ends == 3);
        REQUIRE(controller->getParamNormalized(texel::Color) == .75);
        REQUIRE(controller->setParamNormalized(texel::Color, .125) == kResultOk);
        waitFor([&] {
            return js(page, @"texelDisplay.values[2] === .125") && js(other, @"pointsAt(.125)");
        }, "Host automation did not reach both editors");
        REQUIRE(js(page, @"pointsAt(.75) && stroke(2,'pointercancel')"));
        waitFor([&] {
            return listener->ends == 4 && js(page, @"pointsAt(.125)");
        }, "Cancelled drag did not release the display to automation");
        REQUIRE(listener->valid && listener->changes == changes + 1);
        REQUIRE(peer->removed() == kResultOk && !sibling.subviews.count);
        REQUIRE(js(page, @"stroke(2,'pointerdown'); dispatchEvent(new Event('blur')); true"));
        waitFor([&] { return listener->ends == 5; }, "Unbalanced gesture on blur");
        REQUIRE(listener->valid && listener->changes == changes + 1);
        listener->expectedValue = .5;
        REQUIRE(js(page, @"document.querySelector('texel-editor').shadowRoot.querySelector('input[data-id=\"2\"]')"
                          ".dispatchEvent(new MouseEvent('dblclick')); pointsAt(.5)"));
        waitFor([&] { return listener->ends == 6; }, "Double click did not reset color");
        REQUIRE(listener->valid && controller->getParamNormalized(texel::Color) == .5);
        REQUIRE(js(page,
            @"(() => { const send=x=>window.webkit.messageHandlers.texel.postMessage(x);"
             "send([2, -1, 1]);send([2, true, 1]);send([2, '1', 1]);send([8, 10000, 1]);"
             "send([9, 999, 1]);send([9,60,1.5]);send([9,60.5,.4]);send([2, .1]);"
             "send([2.5, .5, 1]);send([44,.5,1]);send([13,1,1]);"
             "const s=document.querySelector('texel-editor').shadowRoot.querySelector('select');"
             "const o=Array.from(s.options).find(x=>x.textContent.includes('Reed'));"
             "if (!o) return false; s.value=o.value; s.dispatchEvent(new Event('change',{bubbles:true}));"
             "return true })()"));
        waitFor([&] { return listener->restarts > 1; }, "No factory change");
        REQUIRE(listener->restarts == 2 && listener->valid);
        waitFor([&] {
            return js(page, @"window.texelDisplay?.factory===2 && window.texelDisplay.envelope.length===257 && "
                             "!document.querySelector('texel-editor').map");
        }, "Factory shape did not reach panel");
        REQUIRE(controller->getParamNormalized(texel::Mode) == .5);
        REQUIRE(peak(processor) == 0);
        REQUIRE(js(page, @"document.querySelector('texel-editor').shadowRoot.querySelector('[data-key=\"60\"]')"
                          ".dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); true"));
        waitFor([&] { return peak(processor) > 0; }, "Silent preview key");
        REQUIRE(js(page, @"stroke(2,'pointerdown')"));
        const int ends = listener->ends;
        waitFor([&] { return listener->starts > ends; }, "Missing gesture before close");
        REQUIRE(view->removed() == kResultOk && !parent.subviews.count);
        REQUIRE(listener->valid && listener->starts == listener->ends);
        for (int i = 0; i < 30; ++i) peak(processor);
        REQUIRE(peak(processor) == 0);
        REQUIRE(view->attached((__bridge void*)parent, kPlatformTypeNSView) == kResultOk);
        page = (WKWebView*)parent.subviews.firstObject;
        waitFor([&] {
            return !page.loading && js(page, @"document.querySelector('texel-editor')?.factory === 2");
        }, "Reopened editor did not restore the factory patch");
        REQUIRE(checkDials(page));

        // Select a full performance from the embedded bank and play a key.
        REQUIRE(js(page, @"document.querySelector('texel-editor').choose(68); true"));
        waitFor([&] {
            return js(page, @"(() => { const el=document.querySelector('texel-editor');"
                "return el.factory===68 && el.shadowRoot.querySelector('.layers').textContent==='Grain cloud' "
                "&& !el.shadowRoot.querySelector('input[data-id=\"21\"]').disabled })()");
        }, "Performance controls did not reach panel");
        REQUIRE(js(page, @"document.querySelector('texel-editor').send(9,57,1); true"));
        waitFor([&] { return peak(processor) > 0; }, "Silent factory movement");
        REQUIRE(js(page, @"document.querySelector('texel-editor').send(9,57,0); true"));
        // A short factory impact exercises the same TXL2 curves as an import.
        REQUIRE(js(page, @"document.querySelector('texel-editor').choose(36); true"));
        waitFor([&] {
            return js(page, @"!document.querySelector('texel-editor').shadowRoot.querySelector('#page-5').hidden");
        }, "Single hit did not enable strike controls");
        REQUIRE(controller->setParamNormalized(texel::Color, .375) == kResultOk);
        const auto gestures = listener->changes;
        auto save = [&] {
            MemoryStream state;
            REQUIRE(component->getState(&state) == kResultOk);
            const auto* data = reinterpret_cast<const unsigned char*>(state.getData());
            return std::vector<unsigned char>(data, data + state.getSize());
        };
        const auto before = save();
        REQUIRE(js(page, @"(() => { const el=document.querySelector('texel-editor'), r=el.shadowRoot;"
            "el.page(5); if (!r.querySelector('#hardness').offsetWidth || document.body.scrollHeight > 490) return false;"
            "r.querySelector('[data-hardness=\"0\"]').click(); return true })()"));
        waitFor([&] { return save() != before; }, "Soft mallet did not reach component state");
        auto edited = save();
        REQUIRE(edited.size() == before.size() && controller->getParamNormalized(texel::Color) == .375);
        REQUIRE(js(page, @"document.querySelector('texel-editor').send(9,60,1); true"));
        waitFor([&] { return peak(processor) > 0; }, "Strike edit did not play");
        REQUIRE(view->removed() == kResultOk && !parent.subviews.count);
        REQUIRE(view->attached((__bridge void*)parent, kPlatformTypeNSView) == kResultOk);
        page = (WKWebView*)parent.subviews.firstObject;
        waitFor([&] {
            return !page.loading && js(page, @"document.querySelector('texel-editor')?.currentHardness === 0");
        }, "Reopened view lost the strike value");
        REQUIRE(js(page, @"(() => { const el=document.querySelector('texel-editor'); el.page(5);"
            "const loss=el.shadowRoot.querySelector('#loss'); loss.value='60';"
            "loss.dispatchEvent(new Event('change')); return true })()"));
        waitFor([&] { return save() != edited; }, "Body damping did not reach component state");
        REQUIRE(js(page, @"document.querySelector('texel-editor').shadowRoot.querySelector('.restore').click();true"));
        waitFor([&] { return save() == before; }, "Strike reset did not restore the exact captured curves");
        REQUIRE(js(page, @"window.oldSource=document.querySelector('texel-editor').source; true"));
        MemoryStream recalled(edited.data(), edited.size());
        REQUIRE(component->setState(&recalled) == kResultOk && save() == edited);
        waitFor([&] {
            return js(page, @"document.querySelector('texel-editor').source !== oldSource");
        }, "Recall did not change the strike source");
        REQUIRE(js(page, @"(() => { const el=document.querySelector('texel-editor');"
            "if (el.currentHardness !== .5 || el.currentDamping !== 0 || el.captured !== el.detail) return false;"
            "const send=x=>window.webkit.messageHandlers.texel.postMessage(x);"
            "send([11,1,1,0,oldSource,el.detail]); send([11,0,1,0,el.source,'AA==']);"
            "send([11,true,1,0,el.source,el.detail]); el.send(9,60,1); return true })()"));
        waitFor([&] { return peak(processor) > 0; }, "Recalled strike did not play");
        REQUIRE(save() == edited && listener->changes == gestures && listener->valid);
        REQUIRE(view->removed() == kResultOk && !parent.subviews.count);
        REQUIRE(controller->setComponentHandler(nullptr) == kResultOk);
        std::cout << "Offscreen panel passed 35 Blood dials, drag, automation, cancellation, two views, "
                     "recall, preset, preview, strike, detach, and reopen tests.\n";
    }
}
