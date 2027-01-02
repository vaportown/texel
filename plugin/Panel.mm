// SPDX-License-Identifier: MIT
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#include "public.sdk/source/vst/vstsinglecomponenteffect.h"
#include "Panel.h"
#include "Factory.h"
#include "EditorJS.h"
#include <cmath>
#include <cstring>

using texel::plugin::Controls;

namespace {
NSString* document() {
    return @"<!doctype html><meta charset=utf-8>"
            "<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; "
            "script-src 'wasm-unsafe-eval'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">"
            "<style>body{margin:0;background:#111}</style><texel-editor></texel-editor>";
}

bool number(id value) {
    return [value isKindOfClass:NSNumber.class] &&
           CFGetTypeID((__bridge CFTypeRef)value) != CFBooleanGetTypeID() &&
           std::isfinite([value doubleValue]);
}
} // namespace

// This object lives as long as the mounted view. Detach the C++ callbacks
// before WebKit can finish delivering any pending messages.
@interface TexelEditorBridge : NSObject <WKScriptMessageHandler, WKNavigationDelegate> {
    Controls* host;
    __weak WKWebView* browser;
    NSTimer* timer;
    bool sentCatalog;
    bool refreshValues;
    unsigned revision, source;
    int playing;
    float shown[texel::Parameters];
    bool dragging[texel::Parameters];
    bool loaded;
}
- (WKWebView*)mount:(NSView*)parent owner:(Controls*)owner;
- (void)unmount;
@end

@implementation TexelEditorBridge
- (WKWebView*)mount:(NSView*)parent owner:(Controls*)owner {
    host = owner;
    WKWebViewConfiguration* config = [[WKWebViewConfiguration alloc] init];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    NSString* script = [NSString stringWithUTF8String:editorSource];
    WKUserScript* editor = [[WKUserScript alloc] initWithSource:script
        injectionTime:WKUserScriptInjectionTimeAtDocumentEnd forMainFrameOnly:YES];
    [config.userContentController addUserScript:editor];
    [config.userContentController addScriptMessageHandler:self name:@"texel"];

    WKWebView* view = [[WKWebView alloc] initWithFrame:parent.bounds configuration:config];
    browser = view;
    view.navigationDelegate = self;
    view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [parent addSubview:view];
    [view loadHTMLString:document() baseURL:nil];
    __weak TexelEditorBridge* weakSelf = self;
    timer = [NSTimer timerWithTimeInterval:1.0 / 30 repeats:YES block:^(NSTimer*) {
        [weakSelf refresh];
    }];
    [NSRunLoop.mainRunLoop addTimer:timer forMode:NSRunLoopCommonModes];
    return view;
}

- (void)refresh {
    if (!host || !loaded) return;
    const auto state = host->display();
    const bool changed = !sentCatalog || revision != state.revision;
    if (!changed && !refreshValues && playing == state.playing && std::memcmp(shown, state.values, sizeof(shown)) == 0) {
        return;
    }
    refreshValues = false;
    playing = state.playing;
    std::memcpy(shown, state.values, sizeof(shown));
    NSMutableArray* values = [NSMutableArray arrayWithCapacity:texel::Parameters];
    for (float value : state.values) [values addObject:@(value)];
    NSMutableDictionary* data = [@{
        @"name": [NSString stringWithUTF8String:state.name],
        @"factory": @(state.factory), @"root": @(state.root), @"duration": @(state.duration),
        @"playing": @(state.playing), @"values": values, @"programKind": @(state.performance)
    } mutableCopy];
    if (!sentCatalog) {
        NSMutableArray* programs = [NSMutableArray arrayWithCapacity:texel::FactoryCount];
        for (const auto& p : texel::programs) {
            [programs addObject:@{@"name": @(p.name), @"group": @(p.group)}];
        }
        data[@"catalog"] = programs;
        sentCatalog = true;
    }
    // The selected state belongs to the UI thread. Transfer the curves
    // on recall or a strike edit, never while streaming keys or dials.
    if (changed) {
        if (source != state.source) {
            NSMutableArray* points = [NSMutableArray arrayWithCapacity:texel::Points];
            for (int i = 0; i < texel::Points; ++i) [points addObject:@(state.envelope[i])];
            data[@"envelope"] = points;
        }
        NSData* detail = [NSData dataWithBytes:state.detail->bytes length:state.detail->size];
        data[@"detail"] = [detail base64EncodedStringWithOptions:0];
        data[@"source"] = @(state.source);
        data[@"hardness"] = @(state.hardness);
        data[@"damping"] = @(state.damping);
        if (source != state.source && state.captured->size) {
            NSData* base = [NSData dataWithBytes:state.captured->bytes length:state.captured->size];
            data[@"captured"] = [base base64EncodedStringWithOptions:0];
        }
        source = state.source;
        revision = state.revision;
    }
    // Patch names are user text. WebKit passes them as arguments, outside the script.
    [browser callAsyncJavaScript:@"document.querySelector('texel-editor').update(state)"
        arguments:@{@"state":data} inFrame:nil inContentWorld:WKContentWorld.pageWorld
        completionHandler:nil];
}

- (void)finishGestures {
    if (!host) return;
    for (int id = 0; id < texel::Parameters; ++id) {
        if (dragging[id]) host->adjust(id, 0, 2);
        dragging[id] = false;
    }
    host->releaseKeys();
}

- (void)unmount {
    loaded = false;
    [timer invalidate];
    timer = nil;
    [self finishGestures];
    host = nullptr;
    WKWebView* view = browser;
    view.navigationDelegate = nil;
    [view.configuration.userContentController removeScriptMessageHandlerForName:@"texel"];
    [view stopLoading];
    [view removeFromSuperview];
    browser = nil;
}

- (void)webView:(WKWebView*)webView decidePolicyForNavigationAction:(WKNavigationAction*)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    const bool allow = !loaded && action.targetFrame.mainFrame &&
                       [action.request.URL.absoluteString isEqualToString:@"about:blank"];
    decisionHandler(allow ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView*)webView didFinishNavigation:(WKNavigation*)navigation {
    loaded = true;
    sentCatalog = false;
    source = 0;
    [self refresh];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView*)webView {
    if (!host) return;
    [self finishGestures];
    loaded = false;
    [webView loadHTMLString:document() baseURL:nil];
}

- (void)userContentController:(WKUserContentController*)controller
     didReceiveScriptMessage:(WKScriptMessage*)message {
    if (!host || !loaded || message.webView != browser || !message.frameInfo.mainFrame ||
        ![message.name isEqualToString:@"texel"] ||
        ![message.body isKindOfClass:NSArray.class]) return;
    NSArray* args = message.body;
    if (args.count == 6) {
        for (unsigned i = 0; i < 5; ++i) if (!number(args[i])) return;
        const double contact = [args[1] doubleValue], loss = [args[3] doubleValue];
        if ([args[0] doubleValue] != 11 || [args[2] doubleValue] != 1 ||
            contact < 0 || contact > 1 || loss < 0 || loss > 1 || [args[4] doubleValue] != source ||
            ![args[5] isKindOfClass:NSString.class] ||
            [args[5] length] > 4 * ((texel::MaxDetail + 2) / 3)) return;
        NSData* bytes = [[NSData alloc] initWithBase64EncodedString:args[5] options:0];
        if (bytes.length) host->strike(source, float(contact), float(loss),
            static_cast<const unsigned char*>(bytes.bytes), unsigned(bytes.length));
        return;
    }
    if (args.count != 3 || !number(args[0]) || !number(args[1]) || !number(args[2])) return;
    const double code = [args[0] doubleValue], value = [args[1] doubleValue];
    const double action = [args[2] doubleValue];
    if (code == 9) {
        if (value >= 0 && value < 128 && value == std::floor(value) && action > 0 && action <= 1)
            host->preview(int(value), float(action));
        return;
    }
    if (code < 0 || code >= texel::Parameters + 8 || std::floor(code) != code ||
        action < 0 || action > 2 || std::floor(action) != action) return;
    // Codes 8 through 10 are the original preset and keyboard events.
    const int id = int(code) - (code >= 16 ? 8 : 0), phase = int(action);
    if (code < 8 || code >= 16) {
        if (value < 0 || value > 1) return;
        // A keyboard increment can arrive as one edit without a pointer gesture.
        if (phase == 1 && !dragging[id]) {
            host->adjust(id, float(value), 0);
            host->adjust(id, float(value), 1);
            host->adjust(id, float(value), 2);
            refreshValues = true;
            return;
        }
        if (phase == 0 && dragging[id]) return;
        if (phase == 2 && !dragging[id]) return;
        dragging[id] = phase != 2;
        host->adjust(id, float(value), phase);
        // Automation may have moved this dial while its pointer owned the display.
        if (phase == 2) refreshValues = true;
    } else if (phase == 1 && value == std::floor(value) && value >= 0) {
        if (id == 8 && value < texel::FactoryCount) {
            [self finishGestures];
            host->select(int(value));
        } else if (id == 10 && value < 128) {
            host->preview(int(value), 0);
        }
    }
}
@end

namespace texel::plugin {
using namespace Steinberg;

class View final : public Vst::EditorView {
    Controls* controls;
    TexelEditorBridge* bridge = nil;
    WKWebView* web = nil;

public:
    View(Vst::EditController* owner, Controls* target) : EditorView(owner), controls(target) {
        setRect(ViewRect(0, 0, 820, 490));
    }
    ~View() override {
        if (isAttached()) removed();
    }

    tresult PLUGIN_API isPlatformTypeSupported(FIDString type) override {
        return type && std::strcmp(type, kPlatformTypeNSView) == 0 ? kResultTrue : kResultFalse;
    }

    tresult PLUGIN_API attached(void* parent, FIDString type) override {
        if (!parent || isAttached() || !NSThread.isMainThread ||
            isPlatformTypeSupported(type) != kResultTrue) return kResultFalse;
        bridge = [[TexelEditorBridge alloc] init];
        web = [bridge mount:(__bridge NSView*)parent owner:controls];
        return EditorView::attached(parent, type);
    }

    tresult PLUGIN_API removed() override {
        if (!isAttached()) return kResultFalse;
        [bridge unmount];
        web = nil;
        bridge = nil;
        return EditorView::removed();
    }
};

IPlugView* panel(Vst::EditController* owner, Controls* controls) {
    return new View(owner, controls);
}
} // namespace texel::plugin
