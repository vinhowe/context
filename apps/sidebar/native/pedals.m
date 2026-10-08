// The pedals, F13 and F16: taken from every app (an event tap, so no app ever sees them) and
// reported going down and up to src/main/pedals.ts. The tap runs on a thread of its own with its
// own run loop: a tap that's slow to answer holds up every key on the Mac (and macOS turns it
// off), so it must never wait on main.
#include <node_api.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import "pedals.h"

static const CGKeyCode kF13 = 105;
static const CGKeyCode kF16 = 106;

typedef struct {
  int key;
  bool down;
} Press;

static napi_threadsafe_function gPedals = NULL;
static CFMachPortRef gTap = NULL;

static void callJs(napi_env env, napi_value cb, void *context, void *data) {
  (void)context;
  Press *p = data;
  if (env && cb) {
    napi_value argv[2], undefined;
    napi_create_int32(env, p->key, &argv[0]);
    napi_get_boolean(env, p->down, &argv[1]);
    napi_get_undefined(env, &undefined);
    napi_call_function(env, undefined, cb, 2, argv, NULL);
  }
  free(p);
}

static CGEventRef tapped(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *refcon) {
  (void)proxy;
  (void)refcon;
  if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    CGEventTapEnable(gTap, true);
    return event;
  }
  if (type != kCGEventKeyDown && type != kCGEventKeyUp) return event;
  CGKeyCode code = (CGKeyCode)CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode);
  if (code != kF13 && code != kF16) return event;
  if (!CGEventGetIntegerValueField(event, kCGKeyboardEventAutorepeat) && gPedals) {
    Press *p = malloc(sizeof *p);
    p->key = code == kF13 ? 13 : 16;
    p->down = type == kCGEventKeyDown;
    if (napi_call_threadsafe_function(gPedals, p, napi_tsfn_nonblocking) != napi_ok) free(p);
  }
  return NULL;  // no app sees it
}

/** watchPedals(cb: (key: 13 | 16, down: boolean) => void): boolean — take F13 and F16 from every
 *  app and report them (once); whether it could (Accessibility trust). */
napi_value WatchPedals(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_value name, out;
  napi_create_string_utf8(env, "pedals", NAPI_AUTO_LENGTH, &name);
  if (argc > 0 && !gTap) {
    CGEventMask mask = CGEventMaskBit(kCGEventKeyDown) | CGEventMaskBit(kCGEventKeyUp);
    gTap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionDefault, mask, tapped, NULL);
    if (gTap &&
        napi_create_threadsafe_function(env, argv[0], NULL, name, 0, 1, NULL, NULL, NULL, callJs, &gPedals) == napi_ok) {
      napi_unref_threadsafe_function(env, gPedals);
      CFMachPortRef tap = gTap;
      NSThread *thread = [[NSThread alloc] initWithBlock:^{
        CFRunLoopSourceRef src = CFMachPortCreateRunLoopSource(NULL, tap, 0);
        CFRunLoopAddSource(CFRunLoopGetCurrent(), src, kCFRunLoopCommonModes);
        CFRelease(src);
        CGEventTapEnable(tap, true);
        CFRunLoopRun();
      }];
      thread.qualityOfService = NSQualityOfServiceUserInteractive;
      thread.name = @"pedals";
      [thread start];
    }
  }
  napi_get_boolean(env, gTap != NULL, &out);
  return out;
}
