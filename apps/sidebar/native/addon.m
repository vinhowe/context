// The Node API surface of the native module (loaded by src/main/wm.ts as NativeWM).
#include <node_api.h>
#import "banners.h"
#import "dock.h"
#import "front.h"
#import "pedals.h"
#import "spaces.h"
#import "taps.h"
#import "wm.h"

static WM *gWM = nil;

static WM *wm(void) {
  if (!gWM) gWM = [WM new];
  return gWM;
}

static double numProp(napi_env env, napi_value obj, const char *key) {
  napi_value v;
  double d = 0;
  if (napi_get_named_property(env, obj, key, &v) == napi_ok) napi_get_value_double(env, v, &d);
  return d;
}

static CGRect rectProp(napi_env env, napi_value obj, const char *key) {
  napi_value r;
  if (napi_get_named_property(env, obj, key, &r) != napi_ok) return CGRectZero;
  return CGRectMake(numProp(env, r, "x"), numProp(env, r, "y"), numProp(env, r, "width"), numProp(env, r, "height"));
}

static napi_value toJs(napi_env env, id value) {
  napi_value out;
  if ([value isKindOfClass:[NSString class]]) {
    napi_create_string_utf8(env, [value UTF8String], NAPI_AUTO_LENGTH, &out);
  } else if ([value isKindOfClass:[NSNumber class]]) {
    if (CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID()) napi_get_boolean(env, [value boolValue], &out);
    else napi_create_double(env, [value doubleValue], &out);
  } else if ([value isKindOfClass:[NSArray class]]) {
    napi_create_array(env, &out);
    uint32_t i = 0;
    for (id item in value) napi_set_element(env, out, i++, toJs(env, item));
  } else if ([value isKindOfClass:[NSDictionary class]]) {
    napi_create_object(env, &out);
    for (NSString *k in value) napi_set_named_property(env, out, k.UTF8String, toJs(env, value[k]));
  } else {
    napi_get_null(env, &out);
  }
  return out;
}

/** trusted(prompt?: boolean): boolean — Accessibility permission (optionally prompting). */
static napi_value Trusted(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  bool prompt = false;
  if (argc > 0) napi_get_value_bool(env, argv[0], &prompt);
  NSDictionary *opts = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt : @(prompt)};
  return toJs(env, @((BOOL)AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)opts)));
}

/** modifierFlags(): number — current hardware modifier state (no permissions needed). */
static napi_value ModifierFlags(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value out;
  napi_create_double(env, (double)[NSEvent modifierFlags], &out);
  return out;
}

/** pin({ strip, usable }) — start (or update) keeping the strip clear. */
static napi_value Pin(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 1) return NULL;
  [wm() pinStrip:rectProp(env, argv[0], "strip") usable:rectProp(env, argv[0], "usable")];
  return NULL;
}

/** unpin(restore?: boolean): number — stop; optionally put moved windows back. */
static napi_value Unpin(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  bool restore = true;
  if (argc > 0) napi_get_value_bool(env, argv[0], &restore);
  return toJs(env, @([wm() unpinRestoring:restore]));
}

/** yieldKey() — give keyboard focus back to the app underneath without the panel ever leaving
 *  the screen (any order-out shows as a blink). Deactivating our app makes macOS hand
 *  activation, and key focus with it, back to the previously active app. If we aren't active
 *  (the panel became key from a click, which a non-activating panel allows), activate first and
 *  deactivate once that has landed; activation is asynchronous, so doing both at once races.
 *  Accessory apps have no menu bar, so the brief activation shows nothing. */
static id gActivationToken = nil;

/** Activation has landed (or never will): stop waiting, and hand the keyboard back. */
static void finishYield(void) {
  if (!gActivationToken) return;
  [[NSNotificationCenter defaultCenter] removeObserver:gActivationToken];
  gActivationToken = nil;
  [NSApp deactivate];
}

static napi_value YieldKey(napi_env env, napi_callback_info info) {
  (void)info;
  if (NSApp.isActive) {
    [NSApp deactivate];
    return toJs(env, @"deactivate");
  }
  if (gActivationToken) [[NSNotificationCenter defaultCenter] removeObserver:gActivationToken];
  gActivationToken = [[NSNotificationCenter defaultCenter] addObserverForName:NSApplicationDidBecomeActiveNotification
                                                                       object:nil
                                                                        queue:NSOperationQueue.mainQueue
                                                                   usingBlock:^(NSNotification *n) {
                                                                     (void)n;
                                                                     finishYield();
                                                                   }];
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
  [NSApp activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
  // Never leave the observer dangling if activation doesn't come.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    finishYield();
  });
  return toJs(env, @"activate-then-deactivate");
}

/** panelBehavior(nativeWindowHandle) — make the sidebar behave like part of the screen rather
 *  than a window you manage: on every Space, hidden by Mission Control / Exposé (not tiled there),
 *  and out of window cycling. Allowed over fullscreen apps too, so ⌥Space can bring it up there
 *  (main hides it whenever a fullscreen Space is showing and it isn't wanted). Exactly these
 *  flags; Electron's own setters leave "Managed" on, which contradicts "Transient" and keeps it
 *  in Mission Control. */
static napi_value PanelBehavior(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  void *data = NULL;
  size_t len = 0;
  if (argc < 1 || napi_get_buffer_info(env, argv[0], &data, &len) != napi_ok || len < sizeof(void *)) return NULL;
  NSView *view = (__bridge NSView *)(*(void **)data);
  NSWindow *win = view.window;
  if (!win) return NULL;
  win.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorTransient |
                           NSWindowCollectionBehaviorIgnoresCycle | NSWindowCollectionBehaviorFullScreenAuxiliary;
  return toJs(env, @(win.collectionBehavior));
}

/** fullscreenSpace(displayId) — is that display showing an app's fullscreen Space right now? */
static napi_value FullscreenSpace(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  uint32_t display = CGMainDisplayID();
  double d = 0;
  if (argc >= 1 && napi_get_value_double(env, argv[0], &d) == napi_ok && d > 0) display = (uint32_t)d;
  NSString *how = nil;
  int fs = sidebarFullscreen(display, &how);
  return toJs(env, @{@"fullscreen" : fs == 1 ? @YES : @NO, @"how" : how});
}

/** keyState() — debug: is our app active, and which of our windows is key. */
static napi_value KeyState(napi_env env, napi_callback_info info) {
  (void)info;
  NSMutableArray *wins = [NSMutableArray new];
  for (NSWindow *w in NSApp.windows)
    if (w.isVisible)
      [wins addObject:@{
        @"key" : @(w.isKeyWindow),
        @"class" : NSStringFromClass(w.class),
        @"canKey" : @(w.canBecomeKeyWindow),
        @"collectionBehavior" : @(w.collectionBehavior),
        @"level" : @(w.level),
        @"onScreen" : @((w.occlusionState & NSWindowOcclusionStateVisible) != 0),
        @"onActiveSpace" : @(w.isOnActiveSpace),
      }];
  return toJs(env, @{@"active" : @(NSApp.isActive), @"front" : [NSWorkspace sharedWorkspace].frontmostApplication.localizedName ?: @"?", @"windows" : wins});
}

static napi_value Status(napi_env env, napi_callback_info info) {
  (void)info;
  WM *m = wm();
  return toJs(env, @{
    @"pinned" : @(m.pinned),
    @"apps" : @(m.apps.count),
    @"tracked" : @(m.tracked.count),
    @"pending" : @(m.pending.count),
    @"adjustments" : @(m.adjustments),
    @"trusted" : @((BOOL)AXIsProcessTrusted()),
  });
}

static napi_value Windows(napi_env env, napi_callback_info info) {
  (void)info;
  return toJs(env, [wm() windowsSnapshot]);
}

static napi_value DrainLog(napi_env env, napi_callback_info info) {
  (void)info;
  NSArray *lines = [wm().logLines copy];
  [wm().logLines removeAllObjects];
  return toJs(env, lines);
}

/** noNap() — keep the app out of App Nap: it's never the active app, so macOS would throttle it
 *  between uses and the first key after a while would wait. Idle system sleep is still allowed
 *  (unlike Electron's "prevent-app-suspension", which holds the Mac awake). Once; held for life. */
static id gNoNap = nil;

static napi_value NoNap(napi_env env, napi_callback_info info) {
  (void)env;
  (void)info;
  if (!gNoNap)
    gNoNap = [[NSProcessInfo processInfo] beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep |
                                                                   NSActivityLatencyCritical
                                                            reason:@"answers a key at once"];
  return NULL;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"trusted", NULL, Trusted, NULL, NULL, NULL, napi_default, NULL},
      {"modifierFlags", NULL, ModifierFlags, NULL, NULL, NULL, napi_default, NULL},
      {"pin", NULL, Pin, NULL, NULL, NULL, napi_default, NULL},
      {"unpin", NULL, Unpin, NULL, NULL, NULL, napi_default, NULL},
      {"panelBehavior", NULL, PanelBehavior, NULL, NULL, NULL, napi_default, NULL},
      {"fullscreenSpace", NULL, FullscreenSpace, NULL, NULL, NULL, napi_default, NULL},
      {"keyState", NULL, KeyState, NULL, NULL, NULL, napi_default, NULL},
      {"yieldKey", NULL, YieldKey, NULL, NULL, NULL, napi_default, NULL},
      {"status", NULL, Status, NULL, NULL, NULL, napi_default, NULL},
      {"windows", NULL, Windows, NULL, NULL, NULL, napi_default, NULL},
      {"drainLog", NULL, DrainLog, NULL, NULL, NULL, napi_default, NULL},
      {"noNap", NULL, NoNap, NULL, NULL, NULL, napi_default, NULL},
      {"watchBanners", NULL, WatchBanners, NULL, NULL, NULL, napi_default, NULL},
      {"frontWindow", NULL, FrontWindow, NULL, NULL, NULL, napi_default, NULL},
      {"dockFrame", NULL, DockFrame, NULL, NULL, NULL, napi_default, NULL},
      {"watchPedals", NULL, WatchPedals, NULL, NULL, NULL, napi_default, NULL},
      {"watchTaps", NULL, WatchTaps, NULL, NULL, NULL, napi_default, NULL},
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
