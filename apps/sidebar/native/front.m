// What's in front: the frontmost app's name and its focused window's title (through
// Accessibility), for the window history (src/main/attention.ts). An app that's slow to answer is
// given a quarter of a second, so asking never holds main up for long.
#include <node_api.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import "front.h"

static const float kAnswerSecs = 0.25;

static NSString *titleOf(pid_t pid) {
  AXUIElementRef app = AXUIElementCreateApplication(pid);
  AXUIElementSetMessagingTimeout(app, kAnswerSecs);
  CFTypeRef win = NULL, title = NULL;
  NSString *out = @"";
  if (AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute, &win) == kAXErrorSuccess && win) {
    if (AXUIElementCopyAttributeValue((AXUIElementRef)win, kAXTitleAttribute, &title) == kAXErrorSuccess && title &&
        CFGetTypeID(title) == CFStringGetTypeID())
      out = [(__bridge NSString *)title copy];
    if (title) CFRelease(title);
    CFRelease(win);
  }
  CFRelease(app);
  return out;
}

/** frontWindow(): { app, title } | null — the frontmost app and its focused window's title. */
napi_value FrontWindow(napi_env env, napi_callback_info info) {
  (void)info;
  NSRunningApplication *front = [NSWorkspace sharedWorkspace].frontmostApplication;
  napi_value out;
  if (!front) {
    napi_get_null(env, &out);
    return out;
  }
  NSString *name = front.localizedName ?: @"";
  NSString *title = titleOf(front.processIdentifier);
  napi_value app, t;
  napi_create_object(env, &out);
  napi_create_string_utf8(env, name.UTF8String, NAPI_AUTO_LENGTH, &app);
  napi_create_string_utf8(env, title.UTF8String, NAPI_AUTO_LENGTH, &t);
  napi_set_named_property(env, out, "app", app);
  napi_set_named_property(env, out, "title", t);
  return out;
}
