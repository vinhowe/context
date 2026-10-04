#import "spaces.h"
#include <dlfcn.h>
#import "ax.h"

// ---------------------------------------------------------------- fullscreen Spaces
// Private SkyLight calls (long-stable; yabai and Hammerspoon rely on them), looked up at runtime
// so a macOS without them falls back to asking Accessibility instead of failing to load.

typedef int SpacesConnection;
typedef uint64_t SpaceID;
static SpacesConnection (*pMainConnection)(void);
static SpaceID (*pDisplayCurrentSpace)(SpacesConnection, CFStringRef);
static int (*pSpaceType)(SpacesConnection, SpaceID);
static const int kSpaceTypeFullscreen = 4;

static void *lookup(const char *name, const char *alias) {
  void *p = dlsym(RTLD_DEFAULT, name);
  return p ? p : dlsym(RTLD_DEFAULT, alias);
}

/** 1: the Space this display shows is an app's fullscreen Space; 0: it isn't; -1: can't tell. */
static int spaceIsFullscreen(CGDirectDisplayID display) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    pMainConnection = lookup("SLSMainConnectionID", "CGSMainConnectionID");
    pDisplayCurrentSpace = lookup("SLSManagedDisplayGetCurrentSpace", "CGSManagedDisplayGetCurrentSpace");
    pSpaceType = lookup("SLSSpaceGetType", "CGSSpaceGetType");
  });
  if (!pMainConnection || !pDisplayCurrentSpace || !pSpaceType) return -1;
  SpacesConnection cid = pMainConnection();
  SpaceID sid = 0;
  CFUUIDRef uuid = CGDisplayCreateUUIDFromDisplayID(display);
  if (uuid) {
    CFStringRef s = CFUUIDCreateString(NULL, uuid);
    sid = pDisplayCurrentSpace(cid, s);
    CFRelease(s);
    CFRelease(uuid);
  }
  if (!sid) sid = pDisplayCurrentSpace(cid, CFSTR("Main"));  // "Displays have separate Spaces" off
  if (!sid) return -1;
  return pSpaceType(cid, sid) == kSpaceTypeFullscreen ? 1 : 0;
}

/** Fallback: is the frontmost app (not us) showing a fullscreen window? */
static int frontmostIsFullscreen(void) {
  NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
  if (!front || front.processIdentifier == getpid()) return 0;
  AXUIElementRef app = AXUIElementCreateApplication(front.processIdentifier);
  AXUIElementSetMessagingTimeout(app, kAXTimeout);
  CFTypeRef win = NULL;
  int out = 0;
  if (AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute, &win) == kAXErrorSuccess && win) {
    out = axBool((AXUIElementRef)win, CFSTR("AXFullScreen")) == 1;
    CFRelease(win);
  }
  CFRelease(app);
  return out;
}

int sidebarFullscreen(CGDirectDisplayID display, NSString *__autoreleasing *how) {
  int fs = spaceIsFullscreen(display);
  *how = @"spaces";
  if (fs >= 0) return fs;
  *how = @"ax";
  return frontmostIsFullscreen();
}
