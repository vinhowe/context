// Where the Dock's icons are (through Accessibility), so the tasks' row (src/main/border.ts) can
// step aside while the Dock is up: it hides itself until the pointer reaches the screen's edge,
// and its window covers the whole screen either way, so only its list of icons tells. The Dock is
// given a tenth of a second to answer, on a worker thread (the answer is a Promise).
#include <node_api.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import "dock.h"
#import "js.h"

static const float kAnswerSecs = 0.1;

static BOOL frameOf(AXUIElementRef el, CGRect *out) {
  CFTypeRef pos = NULL, size = NULL;
  BOOL ok = AXUIElementCopyAttributeValue(el, kAXPositionAttribute, &pos) == kAXErrorSuccess &&
            AXUIElementCopyAttributeValue(el, kAXSizeAttribute, &size) == kAXErrorSuccess && pos && size &&
            AXValueGetValue((AXValueRef)pos, kAXValueCGPointType, &out->origin) &&
            AXValueGetValue((AXValueRef)size, kAXValueCGSizeType, &out->size);
  if (pos) CFRelease(pos);
  if (size) CFRelease(size);
  return ok;
}

/** The Dock's list of icons, where it is now (global points). */
static BOOL dockList(CGRect *out) {
  NSRunningApplication *dock = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.dock"].firstObject;
  if (!dock) return NO;
  AXUIElementRef app = AXUIElementCreateApplication(dock.processIdentifier);
  AXUIElementSetMessagingTimeout(app, kAnswerSecs);
  CFTypeRef kids = NULL;
  BOOL found = NO;
  if (AXUIElementCopyAttributeValue(app, kAXChildrenAttribute, &kids) == kAXErrorSuccess && kids &&
      CFGetTypeID(kids) == CFArrayGetTypeID()) {
    for (CFIndex i = 0; i < CFArrayGetCount(kids) && !found; i++) {
      AXUIElementRef kid = (AXUIElementRef)CFArrayGetValueAtIndex(kids, i);
      CFTypeRef role = NULL;
      if (AXUIElementCopyAttributeValue(kid, kAXRoleAttribute, &role) == kAXErrorSuccess && role &&
          CFEqual(role, kAXListRole))
        found = frameOf(kid, out);
      if (role) CFRelease(role);
    }
  }
  if (kids) CFRelease(kids);
  CFRelease(app);
  return found;
}

/** dockFrame(): Promise<{ x, y, w, h } | null> — the Dock's icons, global points (top-left
 *  origin), found off the main thread. */
napi_value DockFrame(napi_env env, napi_callback_info info) {
  (void)info;
  return promiseOf(env, "dockFrame", ^id {
    CGRect r;
    if (!dockList(&r)) return nil;
    return @{@"x" : @(r.origin.x), @"y" : @(r.origin.y), @"w" : @(r.size.width), @"h" : @(r.size.height)};
  });
}
