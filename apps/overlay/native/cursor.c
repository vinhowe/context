#include <node_api.h>
#include <CoreGraphics/CoreGraphics.h>
#include <CoreFoundation/CoreFoundation.h>
#include <ApplicationServices/ApplicationServices.h>
#include <objc/runtime.h>
#include <objc/message.h>
#include <string.h>
#include <stdlib.h>

// -- Cursor functions --

static napi_value WarpCursor(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    double x, y;
    napi_get_value_double(env, argv[0], &x);
    napi_get_value_double(env, argv[1], &y);
    CGWarpMouseCursorPosition(CGPointMake(x, y));
    CGAssociateMouseAndMouseCursorPosition(true);
    return NULL;
}

static napi_value HideCursor(napi_env env, napi_callback_info info) {
    CGDisplayHideCursor(kCGDirectMainDisplay);
    id cls = (id)objc_getClass("NSCursor");
    ((void (*)(id, SEL))objc_msgSend)(cls, sel_registerName("hide"));
    return NULL;
}

static napi_value ShowCursor(napi_env env, napi_callback_info info) {
    CGDisplayShowCursor(kCGDirectMainDisplay);
    id cls = (id)objc_getClass("NSCursor");
    ((void (*)(id, SEL))objc_msgSend)(cls, sel_registerName("unhide"));
    return NULL;
}

// -- Helper to set a napi string property --
static void set_string_prop(napi_env env, napi_value obj, const char *key, const char *val) {
    napi_value v;
    napi_create_string_utf8(env, val, strlen(val), &v);
    napi_set_named_property(env, obj, key, v);
}

// -- Active window info using Accessibility API --

static napi_value GetActiveWindow(napi_env env, napi_callback_info info) {
    napi_value result;
    napi_create_object(env, &result);

    // Get frontmost app
    id workspace = ((id (*)(id, SEL))objc_msgSend)(
        (id)objc_getClass("NSWorkspace"),
        sel_registerName("sharedWorkspace")
    );
    id frontApp = ((id (*)(id, SEL))objc_msgSend)(
        workspace,
        sel_registerName("frontmostApplication")
    );
    if (!frontApp) return result;

    // App name
    id appName = ((id (*)(id, SEL))objc_msgSend)(frontApp, sel_registerName("localizedName"));
    if (appName) {
        const char *name = ((const char* (*)(id, SEL))objc_msgSend)(appName, sel_registerName("UTF8String"));
        if (name) set_string_prop(env, result, "app", name);
    }

    // PID
    int pid = ((int (*)(id, SEL))objc_msgSend)(frontApp, sel_registerName("processIdentifier"));
    napi_value pidVal;
    napi_create_int32(env, pid, &pidVal);
    napi_set_named_property(env, result, "pid", pidVal);

    // Bundle ID
    id bundleId = ((id (*)(id, SEL))objc_msgSend)(frontApp, sel_registerName("bundleIdentifier"));
    if (bundleId) {
        const char *bid = ((const char* (*)(id, SEL))objc_msgSend)(bundleId, sel_registerName("UTF8String"));
        if (bid) set_string_prop(env, result, "bundleId", bid);
    }

    // Window title and ID via Accessibility API
    AXUIElementRef appRef = AXUIElementCreateApplication(pid);
    if (appRef) {
        AXUIElementRef focusedWindow = NULL;
        AXError err = AXUIElementCopyAttributeValue(appRef, kAXFocusedWindowAttribute, (CFTypeRef *)&focusedWindow);
        if (err == kAXErrorSuccess && focusedWindow) {
            // Title
            CFStringRef titleRef = NULL;
            err = AXUIElementCopyAttributeValue(focusedWindow, kAXTitleAttribute, (CFTypeRef *)&titleRef);
            if (err == kAXErrorSuccess && titleRef) {
                char titleBuf[1024];
                if (CFStringGetCString(titleRef, titleBuf, sizeof(titleBuf), kCFStringEncodingUTF8)) {
                    set_string_prop(env, result, "title", titleBuf);
                }
                CFRelease(titleRef);
            }

            CFRelease(focusedWindow);
        }
        CFRelease(appRef);
    }

    return result;
}

// -- Scroll gesture phases --
//
// DOM wheel events carry no trackpad phase information, so the renderer can't tell
// where one two-finger gesture ends and the next begins. An NSEvent local monitor
// sees every scroll-wheel event delivered to this app (no extra permissions: it only
// observes our own event stream) and records the latest phase/momentumPhase plus a
// gesture counter that increments on each NSEventPhaseBegan. The renderer reads it
// synchronously right after each wheel event; the monitor always runs first because
// AppKit invokes local monitors before the event is dispatched to the window.

enum {
    kPhaseNone      = 0,
    kPhaseBegan     = 1 << 0,
    kPhaseChanged   = 1 << 2,
    kPhaseEnded     = 1 << 3,
    kPhaseCancelled = 1 << 4,
    kPhaseMayBegin  = 1 << 5,
};

static id g_scrollMonitor = NULL;
static double g_gestureSeq = 0;   // increments on every NSEventPhaseBegan
static double g_eventSeq = 0;     // increments on every scroll-wheel event
static unsigned long g_phase = 0;
static unsigned long g_momentumPhase = 0;

static napi_value StartScrollMonitor(napi_env env, napi_callback_info info) {
    napi_value result;
    if (g_scrollMonitor) {
        napi_get_boolean(env, true, &result);
        return result;
    }
    id (^handler)(id) = ^id(id event) {
        unsigned long phase = ((unsigned long (*)(id, SEL))objc_msgSend)(event, sel_registerName("phase"));
        unsigned long momentum = ((unsigned long (*)(id, SEL))objc_msgSend)(event, sel_registerName("momentumPhase"));
        if (phase & kPhaseBegan) g_gestureSeq += 1;
        g_phase = phase;
        g_momentumPhase = momentum;
        g_eventSeq += 1;
        return event;  // pass through untouched
    };
    unsigned long long mask = 1ULL << 22;  // NSEventMaskScrollWheel
    g_scrollMonitor = ((id (*)(id, SEL, unsigned long long, id))objc_msgSend)(
        (id)objc_getClass("NSEvent"),
        sel_registerName("addLocalMonitorForEventsMatchingMask:handler:"),
        mask,
        (id)(void *)handler
    );
    napi_get_boolean(env, g_scrollMonitor != NULL, &result);
    return result;
}

static napi_value GetScrollState(napi_env env, napi_callback_info info) {
    napi_value result, v;
    napi_create_object(env, &result);
    napi_create_double(env, g_gestureSeq, &v);
    napi_set_named_property(env, result, "gesture", v);
    napi_create_double(env, g_eventSeq, &v);
    napi_set_named_property(env, result, "seq", v);
    napi_create_int32(env, (int32_t)g_phase, &v);
    napi_set_named_property(env, result, "phase", v);
    napi_create_int32(env, (int32_t)g_momentumPhase, &v);
    napi_set_named_property(env, result, "momentumPhase", v);
    return result;
}

static napi_value Init(napi_env env, napi_value exports) {
    napi_property_descriptor props[] = {
        {"warp", NULL, WarpCursor, NULL, NULL, NULL, napi_default, NULL},
        {"hide", NULL, HideCursor, NULL, NULL, NULL, napi_default, NULL},
        {"show", NULL, ShowCursor, NULL, NULL, NULL, napi_default, NULL},
        {"getActiveWindow", NULL, GetActiveWindow, NULL, NULL, NULL, napi_default, NULL},
        {"startScrollMonitor", NULL, StartScrollMonitor, NULL, NULL, NULL, napi_default, NULL},
        {"getScrollState", NULL, GetScrollState, NULL, NULL, NULL, napi_default, NULL},
    };
    napi_define_properties(env, exports, 6, props);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
