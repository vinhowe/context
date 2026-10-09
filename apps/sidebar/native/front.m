// What's in front: the frontmost app's name and its focused window's title (through
// Accessibility), for the window history (src/main/attention.ts). An app that's slow to answer is
// given a quarter of a second, and it's asked on a worker thread: main is never held.
#include <node_api.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import "front.h"
#import "js.h"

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

/** frontWindow(): Promise<{ app, title } | null> — the frontmost app and its focused window's
 *  title, found off the main thread. */
napi_value FrontWindow(napi_env env, napi_callback_info info) {
  (void)info;
  return promiseOf(env, "frontWindow", ^id {
    NSRunningApplication *front = [NSWorkspace sharedWorkspace].frontmostApplication;
    if (!front) return nil;
    return @{@"app" : front.localizedName ?: @"", @"title" : titleOf(front.processIdentifier)};
  });
}
