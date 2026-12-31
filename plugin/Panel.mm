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
            "style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">"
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
    NSArray* envelope;
    unsigned revision;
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
    NSString* source = [NSString stringWithUTF8String:editorSource];
    WKUserScript* editor = [[WKUserScript alloc] initWithSource:source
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
    if (!envelope || revision != state.revision) {
        NSMutableArray* points = [NSMutableArray arrayWithCapacity:texel::Points];
        for (int i = 0; i < texel::Points; ++i) [points addObject:@(state.envelope[i])];
        envelope = points;
        revision = state.revision;
    } else if (playing == state.playing && std::memcmp(shown, state.values, sizeof(shown)) == 0) {
        return;
    }
    playing = state.playing;
    std::memcpy(shown, state.values, sizeof(shown));
    NSMutableArray* values = [NSMutableArray arrayWithCapacity:texel::Parameters];
    for (float value : state.values) [values addObject:@(value)];
    NSDictionary* data = @{
        @"name": [NSString stringWithUTF8String:state.name],
        @"factory": @(state.factory), @"root": @(state.root), @"duration": @(state.duration),
        @"playing": @(state.playing), @"values": values, @"envelope": envelope
    };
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
    envelope = nil;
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
    if (args.count != 3 || !number(args[0]) || !number(args[1]) || !number(args[2])) return;
    const double code = [args[0] doubleValue], value = [args[1] doubleValue];
    const double action = [args[2] doubleValue];
    if (code < 0 || code > 10 || std::floor(code) != code ||
        action < 0 || action > 2 || std::floor(action) != action) return;
    const int id = int(code), phase = int(action);
    if (id < texel::Parameters) {
        if (value < 0 || value > 1) return;
        // A keyboard increment can arrive as one edit without a pointer gesture.
        if (phase == 1 && !dragging[id]) {
            host->adjust(id, float(value), 0);
            host->adjust(id, float(value), 1);
            host->adjust(id, float(value), 2);
            return;
        }
        if (phase == 0 && dragging[id]) return;
        if (phase == 2 && !dragging[id]) return;
        dragging[id] = phase != 2;
        host->adjust(id, float(value), phase);
    } else if (phase == 1 && value == std::floor(value) && value >= 0) {
        if (id == 8 && value < texel::FactoryCount) {
            [self finishGestures];
            host->select(int(value));
        } else if ((id == 9 || id == 10) && value < 128) {
            host->preview(int(value), id == 9);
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
