// Right ⌘ and right ⌥ on their own, for the summon shortcut (⌘ twice) and the task picker (⌥
// once, for when the pedals aren't at hand): this reports each going down and up, and "something
// else" for any other key, modifier or click (never which one); src/shared/taps.ts decides what
// counts as a tap. NSEvent monitors on the main run loop: the global one sees keys going to
// other apps (with Accessibility trust), the local one keys coming to our own windows.
#include <node_api.h>
#include <os/lock.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import "taps.h"

enum { TapDown = 0, TapUp = 1, TapOther = 2, OptionDown = 3, OptionUp = 4 };
typedef struct {
  int kind;
  double ms;
} Tap;

/** Right ⌘'s key code (kVK_RightCommand), and the device-dependent flags for each ⌘. */
static const unsigned short kRightCommandKey = 54;
static const NSUInteger kRightCommandBit = 0x10;
static const NSUInteger kLeftCommandBit = 0x08;
static const NSEventModifierFlags kOthers =
    NSEventModifierFlagShift | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagFunction;
/** Right ⌥'s key code (kVK_RightOption), the device-dependent flags for each ⌥, and what else
 *  can't be held with it. */
static const unsigned short kRightOptionKey = 61;
static const NSUInteger kRightOptionBit = 0x40;
static const NSUInteger kLeftOptionBit = 0x20;
static const NSEventModifierFlags kNotWithOption =
    NSEventModifierFlagShift | NSEventModifierFlagControl | NSEventModifierFlagCommand | NSEventModifierFlagFunction;

static os_unfair_lock gTapsLock = OS_UNFAIR_LOCK_INIT;
static napi_threadsafe_function gTaps = NULL;
static id gGlobal = nil;
static id gLocal = nil;
static BOOL gRightDown = NO;
static BOOL gOptionDown = NO;

static void callJs(napi_env env, napi_value cb, void *context, void *data) {
  (void)context;
  Tap *t = data;
  if (env && cb) {
    napi_value argv[3];
    napi_value undefined;
    napi_create_int32(env, t->kind, &argv[0]);
    napi_create_double(env, t->ms, &argv[1]);
    napi_create_double(env, NSProcessInfo.processInfo.systemUptime * 1000, &argv[2]);
    napi_get_undefined(env, &undefined);
    napi_call_function(env, undefined, cb, 3, argv, NULL);
  }
  free(t);
}

static void report(int kind, NSTimeInterval at) {
  Tap *t = malloc(sizeof *t);
  t->kind = kind;
  t->ms = at * 1000;
  napi_status status = napi_closing;
  os_unfair_lock_lock(&gTapsLock);
  if (gTaps) status = napi_call_threadsafe_function(gTaps, t, napi_tsfn_nonblocking);
  os_unfair_lock_unlock(&gTapsLock);
  if (status != napi_ok) free(t);
}

/** Right ⌥ alone going down or up (whether it was is told apart from right ⌘). */
static BOOL optionAlone(NSEvent *e) {
  NSEventModifierFlags f = e.modifierFlags;
  BOOL right = (f & kRightOptionBit) != 0;
  BOOL alone = !(f & kNotWithOption) && !(f & kLeftOptionBit);
  BOOL changed = right != gOptionDown;
  gOptionDown = right;
  if (e.keyCode != kRightOptionKey || !alone || !changed) return NO;
  report(right ? OptionDown : OptionUp, e.timestamp);
  return YES;
}

/** Right ⌘ or right ⌥ alone going down or up; anything else (a key, a click, another modifier,
 *  either of them with one). */
static void seen(NSEvent *e) {
  if (e.type != NSEventTypeFlagsChanged) {
    report(TapOther, e.timestamp);
    return;
  }
  if (optionAlone(e)) return;
  NSEventModifierFlags f = e.modifierFlags;
  BOOL right = (f & kRightCommandBit) != 0;
  BOOL alone = !(f & kOthers) && !(f & kLeftCommandBit);
  BOOL changed = right != gRightDown;
  gRightDown = right;
  if (e.keyCode == kRightCommandKey && alone && changed) report(right ? TapDown : TapUp, e.timestamp);
  else report(TapOther, e.timestamp);
}

/** watchTaps(cb: (kind, at, now) => void): boolean — start reporting (once), with when it
 *  happened and when it's heard (ms since boot); whether keys going to other apps can be seen
 *  (Accessibility trust). */
napi_value WatchTaps(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_value name;
  napi_create_string_utf8(env, "taps", NAPI_AUTO_LENGTH, &name);
  napi_threadsafe_function created = NULL;
  os_unfair_lock_lock(&gTapsLock);
  BOOL shouldCreate = (argc > 0 && !gTaps);
  os_unfair_lock_unlock(&gTapsLock);
  if (shouldCreate &&
      napi_create_threadsafe_function(env, argv[0], NULL, name, 0, 1, NULL, NULL, NULL, callJs, &created) == napi_ok) {
    napi_unref_threadsafe_function(env, created);
    os_unfair_lock_lock(&gTapsLock);
    gTaps = created;
    os_unfair_lock_unlock(&gTapsLock);
    NSEventMask mask = NSEventMaskFlagsChanged | NSEventMaskKeyDown | NSEventMaskLeftMouseDown |
                       NSEventMaskRightMouseDown | NSEventMaskOtherMouseDown;
    gGlobal = [NSEvent addGlobalMonitorForEventsMatchingMask:mask handler:^(NSEvent *e) { seen(e); }];
    gLocal = [NSEvent addLocalMonitorForEventsMatchingMask:mask
                                                    handler:^NSEvent *(NSEvent *e) {
                                                      seen(e);
                                                      return e;
                                                    }];
  }
  napi_value out;
  napi_get_boolean(env, AXIsProcessTrusted(), &out);
  return out;
}

/** Tear down NSEvent monitors and release gTaps before Node destroys the N-API environment. */
void StopTaps(void) {
  if (gGlobal) {
    [NSEvent removeMonitor:gGlobal];
    gGlobal = nil;
  }
  if (gLocal) {
    [NSEvent removeMonitor:gLocal];
    gLocal = nil;
  }
  os_unfair_lock_lock(&gTapsLock);
  napi_threadsafe_function fn = gTaps;
  gTaps = NULL;
  os_unfair_lock_unlock(&gTapsLock);
  if (fn) napi_release_threadsafe_function(fn, napi_tsfn_abort);
}
