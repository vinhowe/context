// Notification banners, for the sidebar to keep clear of (src/main/banners.ts). Notification
// Center draws them in one full-screen window above everything, so only Accessibility knows each
// banner's frame. It says when that window appears, when its layout changes and when banners go;
// each time (a moment later, so a burst is one look) the banners' frames are read and reported.
// All of it on the Accessibility thread (axloop.m): reading Notification Center's tree is slow.
#include <node_api.h>
#include <os/lock.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import "axloop.h"
#import "banners.h"

static NSString *const kCenter = @"com.apple.notificationcenterui";
static const int64_t kSettleNs = 50 * NSEC_PER_MSEC;
static const int64_t kLandedNs = 600 * NSEC_PER_MSEC;
static const int kMaxDepth = 6;
/** Seconds Notification Center is given to answer each call. */
static const float kAnswerSecs = 0.25;

static os_unfair_lock gBannersLock = OS_UNFAIR_LOCK_INIT;
static napi_threadsafe_function gBanners = NULL;
static id gLaunchObserver = nil;
static AXObserverRef gObserver = NULL;
static pid_t gPid = 0;
static BOOL gPending = NO;

/** A banner's frame, as [x, y, width, height] (top-left origin, points). */
static NSArray *frameOf(AXUIElementRef el) {
  CFTypeRef pv = NULL, sv = NULL;
  CGPoint p = CGPointZero;
  CGSize s = CGSizeZero;
  BOOL ok = AXUIElementCopyAttributeValue(el, kAXPositionAttribute, &pv) == kAXErrorSuccess &&
            AXUIElementCopyAttributeValue(el, kAXSizeAttribute, &sv) == kAXErrorSuccess &&
            AXValueGetValue(pv, kAXValueCGPointType, &p) && AXValueGetValue(sv, kAXValueCGSizeType, &s);
  if (pv) CFRelease(pv);
  if (sv) CFRelease(sv);
  return ok ? @[ @(p.x), @(p.y), @(s.width), @(s.height) ] : nil;
}

/** Is this element the open panel's own (its heading, or a widget)? Banners alone have neither. */
static BOOL panelPart(AXUIElementRef el) {
  CFTypeRef role = NULL;
  if (AXUIElementCopyAttributeValue(el, kAXRoleAttribute, &role) != kAXErrorSuccess || !role) return NO;
  NSString *r = CFGetTypeID(role) == CFStringGetTypeID() ? (__bridge NSString *)role : @"";
  BOOL part = [r isEqual:@"AXHeading"] || [r isEqual:@"AXOpaqueProviderGroup"];
  CFRelease(role);
  return part;
}

/** The banners (and alerts) under an element, each one's frame; `panel` set when it's the open
 *  Notification Center panel, which lists them all down the screen (not banners to keep clear of). */
static void collect(AXUIElementRef el, int depth, NSMutableArray *out, BOOL *panel) {
  if (depth > kMaxDepth || *panel) return;
  if (panelPart(el)) {
    *panel = YES;
    return;
  }
  CFTypeRef sub = NULL;
  if (AXUIElementCopyAttributeValue(el, kAXSubroleAttribute, &sub) == kAXErrorSuccess && sub) {
    NSString *s = CFGetTypeID(sub) == CFStringGetTypeID() ? (__bridge NSString *)sub : @"";
    BOOL banner = [s hasPrefix:@"AXNotificationCenterBanner"] || [s hasPrefix:@"AXNotificationCenterAlert"];
    CFRelease(sub);
    if (banner) {
      NSArray *f = frameOf(el);
      if (f) [out addObject:f];
      return;
    }
  }
  CFTypeRef kids = NULL;
  if (AXUIElementCopyAttributeValue(el, kAXChildrenAttribute, &kids) != kAXErrorSuccess || !kids) return;
  NSArray *list = (__bridge_transfer NSArray *)kids;
  for (id kid in list) collect((__bridge AXUIElementRef)kid, depth + 1, out, panel);
}

static void callJs(napi_env env, napi_value cb, void *context, void *data) {
  (void)context;
  NSArray *rects = (__bridge_transfer NSArray *)data;
  if (!env || !cb) return;
  napi_value arr, undefined;
  napi_create_array(env, &arr);
  const char *keys[] = {"x", "y", "width", "height"};
  uint32_t i = 0;
  for (NSArray *r in rects) {
    napi_value o;
    napi_create_object(env, &o);
    for (int k = 0; k < 4; k++) {
      napi_value v;
      napi_create_double(env, [r[k] doubleValue], &v);
      napi_set_named_property(env, o, keys[k], v);
    }
    napi_set_element(env, arr, i++, o);
  }
  napi_get_undefined(env, &undefined);
  napi_call_function(env, undefined, cb, 1, &arr, NULL);
}

static void look(void) {
  gPending = NO;
  NSMutableArray *out = [NSMutableArray new];
  BOOL panel = NO;
  if (gPid) {
    AXUIElementRef app = AXUIElementCreateApplication(gPid);
    AXUIElementSetMessagingTimeout(app, kAnswerSecs);
    CFTypeRef wins = NULL;
    if (AXUIElementCopyAttributeValue(app, kAXWindowsAttribute, &wins) == kAXErrorSuccess && wins) {
      for (id w in (__bridge_transfer NSArray *)wins) collect((__bridge AXUIElementRef)w, 0, out, &panel);
    }
    CFRelease(app);
  }
  if (panel) [out removeAllObjects];  // the panel is open: it covers the sidebar as it covers anything
  void *data = (__bridge_retained void *)out;
  napi_status status = napi_closing;
  os_unfair_lock_lock(&gBannersLock);
  if (gBanners) status = napi_call_threadsafe_function(gBanners, data, napi_tsfn_nonblocking);
  os_unfair_lock_unlock(&gBannersLock);
  if (status != napi_ok) CFRelease(data);
}

static void soon(void) {
  if (gPending) return;
  gPending = YES;
  axAfter((double)kSettleNs / NSEC_PER_SEC, @"banners", ^{
    look();
  });
  // A banner slides in: look again once it has landed.
  axAfter((double)kLandedNs / NSEC_PER_SEC, @"banners", ^{
    look();
  });
}

static void changed(AXObserverRef observer, AXUIElementRef el, CFStringRef note, void *refcon) {
  (void)observer;
  (void)el;
  (void)note;
  (void)refcon;
  soon();
}

/** Watch Notification Center (again, if it was relaunched). On the Accessibility thread. */
static void watchCenter(pid_t pid) {
  if (gObserver) {
    CFRunLoopRemoveSource(axLoop(), AXObserverGetRunLoopSource(gObserver), kCFRunLoopCommonModes);
    CFRelease(gObserver);
    gObserver = NULL;
  }
  gPid = pid;
  if (!pid || AXObserverCreate(pid, changed, &gObserver) != kAXErrorSuccess) return;
  AXUIElementRef app = AXUIElementCreateApplication(pid);
  for (NSString *n in @[ @"AXWindowCreated", @"AXLayoutChanged", @"AXUIElementDestroyed" ])
    AXObserverAddNotification(gObserver, app, (__bridge CFStringRef)n, NULL);
  CFRelease(app);
  CFRunLoopAddSource(axLoop(), AXObserverGetRunLoopSource(gObserver), kCFRunLoopCommonModes);
  soon();
}

static pid_t centerPid(void) {
  return [NSRunningApplication runningApplicationsWithBundleIdentifier:kCenter].firstObject.processIdentifier;
}

/** watchBanners(cb: (rects) => void): boolean — start reporting where notification banners are
 *  (once), each time they change; whether it could (Accessibility trust, Notification Center). */
napi_value WatchBanners(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_value name;
  napi_create_string_utf8(env, "banners", NAPI_AUTO_LENGTH, &name);
  napi_threadsafe_function created = NULL;
  os_unfair_lock_lock(&gBannersLock);
  BOOL shouldCreate = (argc > 0 && !gBanners);
  os_unfair_lock_unlock(&gBannersLock);
  if (shouldCreate &&
      napi_create_threadsafe_function(env, argv[0], NULL, name, 0, 1, NULL, NULL, NULL, callJs, &created) == napi_ok) {
    napi_unref_threadsafe_function(env, created);
    os_unfair_lock_lock(&gBannersLock);
    gBanners = created;
    os_unfair_lock_unlock(&gBannersLock);
    gLaunchObserver = [[NSWorkspace sharedWorkspace].notificationCenter
        addObserverForName:NSWorkspaceDidLaunchApplicationNotification
                    object:nil
                     queue:NSOperationQueue.mainQueue
                usingBlock:^(NSNotification *n) {
                  NSRunningApplication *a = n.userInfo[NSWorkspaceApplicationKey];
                  if (![a.bundleIdentifier isEqual:kCenter]) return;
                  pid_t pid = a.processIdentifier;
                  axAsync(@"banners watch", ^{
                    watchCenter(pid);
                  });
                }];
    pid_t pid = centerPid();
    axSync(1.0, ^{
      watchCenter(pid);
    });
  }
  napi_value out;
  napi_get_boolean(env, AXIsProcessTrusted() && gObserver != NULL, &out);
  return out;
}

/** Tear down banner observation before Node destroys the N-API environment (prevents SIGABRT in uv_mutex_lock). */
void StopBanners(void) {
  if (gLaunchObserver) {
    [[NSWorkspace sharedWorkspace].notificationCenter removeObserver:gLaunchObserver];
    gLaunchObserver = nil;
  }
  os_unfair_lock_lock(&gBannersLock);
  napi_threadsafe_function fn = gBanners;
  gBanners = NULL;
  os_unfair_lock_unlock(&gBannersLock);
  if (fn) napi_release_threadsafe_function(fn, napi_tsfn_abort);
  axAsync(@"banners stop", ^{
    if (gObserver) {
      CFRunLoopRemoveSource(axLoop(), AXObserverGetRunLoopSource(gObserver), kCFRunLoopCommonModes);
      CFRelease(gObserver);
      gObserver = NULL;
    }
    gPid = 0;
  });
}
