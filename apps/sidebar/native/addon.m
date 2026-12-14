// The Node API surface of the native module (loaded by src/main/wm.ts as NativeWM).
#include <libproc.h>
#include <node_api.h>
#import <UserNotifications/UserNotifications.h>
#import "banners.h"
#import "js.h"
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

/** mouseDown(): boolean — whether the primary mouse button is pressed (no permissions needed). */
static napi_value MouseDown(napi_env env, napi_callback_info info) {
  (void)info;
  return toJs(env, @((BOOL)CGEventSourceButtonState(kCGEventSourceStateCombinedSessionState, kCGMouseButtonLeft)));
}

/** pin({ strip, usable }) — start (or update) keeping the strip clear. Returns at once; the work
 *  is the Accessibility thread's (axloop.m). */
static napi_value Pin(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 1) return NULL;
  CGRect strip = rectProp(env, argv[0], "strip"), usable = rectProp(env, argv[0], "usable");
  WM *m = wm();
  axAsync(@"pin", ^{
    [m pinStrip:strip usable:usable];
  });
  return NULL;
}

/** Waiting for windows to be put back as the app quits, at most (seconds). */
static const double kQuitRestoreSecs = 3;

/** unpin(restore?: boolean, quitting?: boolean) — stop; optionally put moved windows back. Returns
 *  at once, unless quitting: then it waits until they're back (the process is about to end). */
static napi_value Unpin(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  bool restore = true, quitting = false;
  if (argc > 0) napi_get_value_bool(env, argv[0], &restore);
  if (argc > 1) napi_get_value_bool(env, argv[1], &quitting);
  WM *m = wm();
  if (quitting)
    axSync(kQuitRestoreSecs, ^{
      [m unpinRestoring:restore now:YES];
    });
  else
    axAsync(@"unpin", ^{
      [m unpinRestoring:restore now:NO];
    });
  return NULL;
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

extern BOOL setWindowCornerRadius(NSWindow *win, CGFloat radius);

/** setWindowCornerRadius(nativeWindowHandle, radius) — tune a macOS 26+ window's corner radius
 *  to stay concentric with its top-left chrome (e.g. inset + inner widget radius). */
static napi_value SetWindowCornerRadius(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  void *data = NULL;
  size_t len = 0;
  double radius = 0;
  if (argc < 2 || napi_get_buffer_info(env, argv[0], &data, &len) != napi_ok || len < sizeof(void *) ||
      napi_get_value_double(env, argv[1], &radius) != napi_ok) {
    return toJs(env, @NO);
  }
  NSView *view = (__bridge NSView *)(*(void **)data);
  NSWindow *win = view.window;
  BOOL ok = setWindowCornerRadius(win, (CGFloat)radius);
  return toJs(env, @(ok));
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
  @autoreleasepool {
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
}

/** keyState() — debug: is our app active, and which of our windows is key. */
static napi_value KeyState(napi_env env, napi_callback_info info) {
  (void)info;
  @autoreleasepool {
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
}

/** Waiting for the Accessibility thread to answer a debugging question, at most (seconds). */
static const double kAskSecs = 0.5;

/** status() — debug: the window manager's counts, read on its thread (null if it's busy). */
static napi_value Status(napi_env env, napi_callback_info info) {
  (void)info;
  @autoreleasepool {
    WM *m = wm();
    __block NSDictionary *out = nil;
    axSync(kAskSecs, ^{
      out = @{
        @"pinned" : @(m.pinned),
        @"apps" : @(m.apps.count),
        @"tracked" : @(m.tracked.count),
        @"pending" : @(m.pending.count),
        @"adjustments" : @(m.adjustments),
        @"trusted" : @((BOOL)AXIsProcessTrusted()),
      };
    });
    return toJs(env, out);
  }
}

/** windows() — debug: every app's windows, read on the Accessibility thread (empty if busy). */
static napi_value Windows(napi_env env, napi_callback_info info) {
  (void)info;
  @autoreleasepool {
    WM *m = wm();
    __block NSArray *out = @[];
    axSync(kAskSecs * 4, ^{
      out = [m windowsSnapshot];
    });
    return toJs(env, out);
  }
}

static napi_value DrainLog(napi_env env, napi_callback_info info) {
  (void)info;
  @autoreleasepool {
    return toJs(env, [wm() drainLog]);
  }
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

/** processFootprints(pids: number[]) — exact macOS phys_footprint & resident_size (KiB) via
 *  proc_pid_rusage(RUSAGE_INFO_V4). Matches Activity Monitor and Chrome Task Manager, capturing
 *  Metal/IOSurface GPU memory and compressed pages that RSS misses. */
static napi_value ProcessFootprints(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_value out;
  napi_create_object(env, &out);
  if (argc < 1) return out;
  bool isArr = false;
  if (napi_is_array(env, argv[0], &isArr) != napi_ok || !isArr) return out;
  uint32_t len = 0;
  napi_get_array_length(env, argv[0], &len);
  for (uint32_t i = 0; i < len; i++) {
    napi_value el;
    int32_t pid = 0;
    if (napi_get_element(env, argv[0], i, &el) != napi_ok || napi_get_value_int32(env, el, &pid) != napi_ok || pid <= 0)
      continue;
    struct rusage_info_v4 ri;
    memset(&ri, 0, sizeof(ri));
    if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&ri) != 0) continue;
    napi_value rec, fp, res;
    napi_create_object(env, &rec);
    napi_create_double(env, (double)(ri.ri_phys_footprint / 1024ULL), &fp);
    napi_create_double(env, (double)(ri.ri_resident_size / 1024ULL), &res);
    napi_set_named_property(env, rec, "footprintKb", fp);
    napi_set_named_property(env, rec, "residentKb", res);
    char key[16];
    snprintf(key, sizeof(key), "%d", pid);
    napi_set_named_property(env, out, key, rec);
  }
  return out;
}

/** clearNotifications(title?: string) — remove delivered notifications from macOS Notification
 *  Center (all when omitted, or those matching `title`). Handles notifications orphaned across
 *  app restarts / crashes where Electron's in-memory Notification handles are gone. */
static napi_value ClearNotifications(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    NSString *matchTitle = nil;
    if (argc > 0) {
      napi_valuetype t = napi_undefined;
      if (napi_typeof(env, argv[0], &t) == napi_ok && t == napi_string) {
        size_t len = 0;
        if (napi_get_value_string_utf8(env, argv[0], NULL, 0, &len) == napi_ok && len > 0) {
          char *buf = (char *)malloc(len + 1);
          if (buf) {
            if (napi_get_value_string_utf8(env, argv[0], buf, len + 1, &len) == napi_ok) {
              matchTitle = [NSString stringWithUTF8String:buf];
            }
            free(buf);
          }
        }
      }
    }

    if (NSBundle.mainBundle.bundleIdentifier != nil) {
      @try {
        UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
        if (matchTitle == nil) {
          [center removeAllDeliveredNotifications];
        } else {
          [center getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *notes) {
            @autoreleasepool {
              NSMutableArray<NSString *> *ids = [NSMutableArray new];
              for (UNNotification *note in notes) {
                if ([note.request.content.title isEqualToString:matchTitle]) {
                  [ids addObject:note.request.identifier];
                }
              }
              if (ids.count > 0) [center removeDeliveredNotificationsWithIdentifiers:ids];
            }
          }];
        }
      } @catch (NSException *) {
        // Unbundled or restricted process — fall through to legacy center.
      }
    }

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    @try {
      NSUserNotificationCenter *legacy = [NSUserNotificationCenter defaultUserNotificationCenter];
      if (matchTitle == nil) {
        [legacy removeAllDeliveredNotifications];
      } else {
        for (NSUserNotification *note in [legacy.deliveredNotifications copy]) {
          if ([note.title isEqualToString:matchTitle]) [legacy removeDeliveredNotification:note];
        }
      }
    } @catch (NSException *) {
      // Ignore if legacy center is unavailable.
    }
#pragma clang diagnostic pop

    return NULL;
  }
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"trusted", NULL, Trusted, NULL, NULL, NULL, napi_default, NULL},
      {"modifierFlags", NULL, ModifierFlags, NULL, NULL, NULL, napi_default, NULL},
      {"mouseDown", NULL, MouseDown, NULL, NULL, NULL, napi_default, NULL},
      {"pin", NULL, Pin, NULL, NULL, NULL, napi_default, NULL},
      {"unpin", NULL, Unpin, NULL, NULL, NULL, napi_default, NULL},
      {"panelBehavior", NULL, PanelBehavior, NULL, NULL, NULL, napi_default, NULL},
      {"setWindowCornerRadius", NULL, SetWindowCornerRadius, NULL, NULL, NULL, napi_default, NULL},
      {"fullscreenSpace", NULL, FullscreenSpace, NULL, NULL, NULL, napi_default, NULL},
      {"keyState", NULL, KeyState, NULL, NULL, NULL, napi_default, NULL},
      {"yieldKey", NULL, YieldKey, NULL, NULL, NULL, napi_default, NULL},
      {"status", NULL, Status, NULL, NULL, NULL, napi_default, NULL},
      {"windows", NULL, Windows, NULL, NULL, NULL, napi_default, NULL},
      {"drainLog", NULL, DrainLog, NULL, NULL, NULL, napi_default, NULL},
      {"noNap", NULL, NoNap, NULL, NULL, NULL, napi_default, NULL},
      {"processFootprints", NULL, ProcessFootprints, NULL, NULL, NULL, napi_default, NULL},
      {"clearNotifications", NULL, ClearNotifications, NULL, NULL, NULL, napi_default, NULL},
      {"watchBanners", NULL, WatchBanners, NULL, NULL, NULL, napi_default, NULL},
      {"watchTaps", NULL, WatchTaps, NULL, NULL, NULL, napi_default, NULL},
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
