// Pinned-strip window manager (macOS Accessibility API).
//
// While pinned, the sidebar owns a vertical strip at one edge of a display. Every standard
// window of every other app is kept out of it: windows that overlap get their edge pulled back
// to the strip (shrink), or, when shrinking would squash them (or the app refuses the size),
// get slid out whole (move). Enforcement waits for the mouse to come up, so live drags and
// resizes are never fought mid-gesture; a window dropped onto the strip settles beside it.
//
// Observation is event-driven: one AXObserver per app (window created / focus / main window
// changed) plus per-window moved / resized / deminiaturized / destroyed, and NSWorkspace
// launches, terminations, activations, and Space changes for rescans. All callbacks run on the
// main run loop (Electron's main process thread), so there is no locking.
//
// On unpin, windows we moved are restored to where they were, unless you've moved them since.

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <dlfcn.h>
#include <node_api.h>

// Private but long-stable (yabai, AltTab, Rectangle all rely on it): AX element → CGWindowID.
extern AXError _AXUIElementGetWindow(AXUIElementRef element, CGWindowID *identifier);

static const CGFloat kMinShrinkWidth = 360;   // never squash a window narrower than this
static const double kAXTimeout = 0.25;        // seconds; a hung app must not stall us
static const NSUInteger kLogCap = 400;

// ---------------------------------------------------------------- AX helpers

static BOOL axGetFrame(AXUIElementRef win, CGRect *out) {
  CFTypeRef posRef = NULL, sizeRef = NULL;
  CGPoint p;
  CGSize s;
  BOOL ok = NO;
  if (AXUIElementCopyAttributeValue(win, kAXPositionAttribute, &posRef) == kAXErrorSuccess &&
      AXUIElementCopyAttributeValue(win, kAXSizeAttribute, &sizeRef) == kAXErrorSuccess &&
      AXValueGetValue((AXValueRef)posRef, kAXValueCGPointType, &p) &&
      AXValueGetValue((AXValueRef)sizeRef, kAXValueCGSizeType, &s)) {
    *out = CGRectMake(p.x, p.y, s.width, s.height);
    ok = YES;
  }
  if (posRef) CFRelease(posRef);
  if (sizeRef) CFRelease(sizeRef);
  return ok;
}

static void axSetSize(AXUIElementRef win, CGSize s) {
  AXValueRef v = AXValueCreate(kAXValueCGSizeType, &s);
  AXUIElementSetAttributeValue(win, kAXSizeAttribute, v);
  CFRelease(v);
}

static void axSetPosition(AXUIElementRef win, CGPoint p) {
  AXValueRef v = AXValueCreate(kAXValueCGPointType, &p);
  AXUIElementSetAttributeValue(win, kAXPositionAttribute, v);
  CFRelease(v);
}

static NSString *axString(AXUIElementRef el, CFStringRef attr) {
  CFTypeRef v = NULL;
  if (AXUIElementCopyAttributeValue(el, attr, &v) != kAXErrorSuccess || !v) return nil;
  NSString *s = nil;
  if (CFGetTypeID(v) == CFStringGetTypeID()) s = [(__bridge NSString *)v copy];
  CFRelease(v);
  return s;
}

static int axBool(AXUIElementRef el, CFStringRef attr) {  // -1 unknown, 0/1
  CFTypeRef v = NULL;
  if (AXUIElementCopyAttributeValue(el, attr, &v) != kAXErrorSuccess || !v) return -1;
  int out = -1;
  if (CFGetTypeID(v) == CFBooleanGetTypeID()) out = CFBooleanGetValue((CFBooleanRef)v) ? 1 : 0;
  CFRelease(v);
  return out;
}

static CGWindowID axWindowId(AXUIElementRef win) {
  CGWindowID wid = 0;
  if (_AXUIElementGetWindow(win, &wid) != kAXErrorSuccess) return 0;
  return wid;
}

static BOOL nearlyEqual(CGRect a, CGRect b) {
  return fabs(a.origin.x - b.origin.x) < 2 && fabs(a.origin.y - b.origin.y) < 2 &&
         fabs(a.size.width - b.size.width) < 2 && fabs(a.size.height - b.size.height) < 2;
}

static BOOL overlapsStrip(CGRect f, CGRect strip) {
  CGRect i = CGRectIntersection(f, strip);
  return !CGRectIsNull(i) && i.size.width >= 1 && i.size.height >= 1;
}

static NSString *rectStr(CGRect r) {
  return [NSString stringWithFormat:@"%.0f,%.0f %.0fx%.0f", r.origin.x, r.origin.y, r.size.width, r.size.height];
}

// ---------------------------------------------------------------- bookkeeping objects

/** Retains an AX element for use from blocks / collections. */
@interface AXBox : NSObject
@property(nonatomic, readonly) AXUIElementRef ref;
- (instancetype)initWithRef:(AXUIElementRef)ref;
@end
@implementation AXBox
- (instancetype)initWithRef:(AXUIElementRef)ref {
  if ((self = [super init])) {
    _ref = (AXUIElementRef)CFRetain(ref);
  }
  return self;
}
- (void)dealloc {
  if (_ref) CFRelease(_ref);
}
@end

/** A window we've adjusted: where it was, and what we last set. */
@interface Tracked : NSObject
@property(nonatomic, strong) AXBox *window;
@property(nonatomic) pid_t pid;
@property(nonatomic) CGRect original;
@property(nonatomic) CGRect applied;
@end
@implementation Tracked
@end

/** One app's observer and the windows already registered on it. */
@interface AppObs : NSObject
@property(nonatomic) AXObserverRef observer;
@property(nonatomic, strong) AXBox *app;
@property(nonatomic, strong) NSMutableSet<NSNumber *> *windows;
@property(nonatomic) BOOL appNotificationsOk;
@end
@implementation AppObs
- (void)dealloc {
  if (_observer) {
    CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(_observer), kCFRunLoopCommonModes);
    CFRelease(_observer);
  }
}
@end

// ---------------------------------------------------------------- the manager

typedef NS_ENUM(NSInteger, StripSide) { StripLeft, StripRight };

@interface WM : NSObject
@property(nonatomic) BOOL pinned;
@property(nonatomic) CGRect strip;   // reserved for the sidebar (top-left global coords, points)
@property(nonatomic) CGRect usable;  // the display's work area minus the strip
@property(nonatomic) StripSide side;
@property(nonatomic) pid_t ownPid;
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, AppObs *> *apps;     // pid → observer
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, Tracked *> *tracked; // window id → record
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, AXBox *> *pending;   // window id → element
@property(nonatomic, strong) NSMutableArray<NSString *> *logLines;
@property(nonatomic, strong) NSMutableArray *workspaceTokens;
@property(nonatomic) NSUInteger adjustments;
- (void)handle:(AXUIElementRef)el notification:(NSString *)note;
@end

static void axCallback(AXObserverRef observer, AXUIElementRef element, CFStringRef notification, void *refcon) {
  (void)observer;
  WM *wm = (__bridge WM *)refcon;
  [wm handle:element notification:(__bridge NSString *)notification];
}

@implementation WM

- (instancetype)init {
  if ((self = [super init])) {
    _apps = [NSMutableDictionary new];
    _tracked = [NSMutableDictionary new];
    _pending = [NSMutableDictionary new];
    _logLines = [NSMutableArray new];
    _workspaceTokens = [NSMutableArray new];
    _ownPid = getpid();
    AXUIElementRef sys = AXUIElementCreateSystemWide();
    AXUIElementSetMessagingTimeout(sys, kAXTimeout);
    CFRelease(sys);
  }
  return self;
}

- (void)log:(NSString *)fmt, ... NS_FORMAT_FUNCTION(1, 2) {
  va_list args;
  va_start(args, fmt);
  NSString *line = [[NSString alloc] initWithFormat:fmt arguments:args];
  va_end(args);
  NSString *stamped = [NSString stringWithFormat:@"%.3f %@", [NSDate date].timeIntervalSince1970, line];
  [self.logLines addObject:stamped];
  if (self.logLines.count > kLogCap) [self.logLines removeObjectsInRange:NSMakeRange(0, self.logLines.count - kLogCap)];
}

// ---- lifecycle

- (void)pinStrip:(CGRect)strip usable:(CGRect)usable sweep:(BOOL)sweep {
  BOOL changed = !self.pinned || !CGRectEqualToRect(strip, self.strip) || !CGRectEqualToRect(usable, self.usable);
  self.strip = strip;
  self.usable = usable;
  self.side = (CGRectGetMidX(strip) > CGRectGetMidX(usable)) ? StripRight : StripLeft;
  if (!self.pinned) {
    self.pinned = YES;
    [self startWorkspaceObservers];
    [self log:@"pin strip=%@ usable=%@ side=%@", rectStr(strip), rectStr(usable), self.side == StripRight ? @"right" : @"left"];
  } else if (changed) {
    [self log:@"repin strip=%@ usable=%@", rectStr(strip), rectStr(usable)];
  }
  // Never block the caller: scanning means a round trip to every app (and a slow app can take a
  // quarter second per call). Queue one small task per app instead; each enforces its own windows.
  (void)sweep;
  [self scanAllAsync];
}

- (NSUInteger)unpinRestoring:(BOOL)restore {
  if (!self.pinned) return 0;
  self.pinned = NO;
  NSArray<Tracked *> *toRestore = restore ? self.tracked.allValues : @[];
  [self.tracked removeAllObjects];
  [self.pending removeAllObjects];
  // App observers and workspace observers stay registered while unpinned (every handler checks
  // `pinned`), so pinning again doesn't rebuild ~80 of them. Windows are given back one per
  // queued task, after the caller has already moved on; a re-pin in between cancels the rest.
  __weak WM *weak = self;
  for (Tracked *t in toRestore) {
    dispatch_async(dispatch_get_main_queue(), ^{
      WM *wm = weak;
      if (!wm || wm.pinned) return;
      CGRect now;
      if (!axGetFrame(t.window.ref, &now)) return;
      if (!nearlyEqual(now, t.applied)) return;  // you've moved it since; leave it
      [wm setFrame:t.window.ref to:t.original pid:t.pid];
    });
  }
  [self log:@"unpin restoring=%lu", (unsigned long)toRestore.count];
  return toRestore.count;
}

- (void)startWorkspaceObservers {
  if (self.workspaceTokens.count) return;  // registered once, kept while unpinned
  NSNotificationCenter *nc = [NSWorkspace sharedWorkspace].notificationCenter;
  __weak WM *weak = self;
  void (^appNote)(NSNotification *, void (^)(NSRunningApplication *)) = ^(NSNotification *n, void (^f)(NSRunningApplication *)) {
    NSRunningApplication *app = n.userInfo[NSWorkspaceApplicationKey];
    if (app) f(app);
  };
  [self.workspaceTokens addObject:[nc addObserverForName:NSWorkspaceDidLaunchApplicationNotification object:nil
      queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *n) {
        appNote(n, ^(NSRunningApplication *app) {
          // A fresh app may not answer AX yet: try now and again shortly.
          [weak observeApp:app];
          dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.6 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ [weak observeApp:app]; [weak scanPid:app.processIdentifier]; });
          dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ [weak observeApp:app]; [weak scanPid:app.processIdentifier]; });
        });
      }]];
  [self.workspaceTokens addObject:[nc addObserverForName:NSWorkspaceDidTerminateApplicationNotification object:nil
      queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *n) {
        appNote(n, ^(NSRunningApplication *app) { [weak forgetPid:app.processIdentifier]; });
      }]];
  [self.workspaceTokens addObject:[nc addObserverForName:NSWorkspaceDidActivateApplicationNotification object:nil
      queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *n) {
        appNote(n, ^(NSRunningApplication *app) { [weak observeApp:app]; [weak scanPid:app.processIdentifier]; });
      }]];
  [self.workspaceTokens addObject:[nc addObserverForName:NSWorkspaceActiveSpaceDidChangeNotification object:nil
      queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *n) {
        (void)n;
        // Windows on the new Space only become visible to AX once we're there.
        [weak scanAllAsync];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.4 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ [weak scanAllAsync]; });
      }]];
}

// ---- observation

- (BOOL)manageableApp:(NSRunningApplication *)app {
  if (app.processIdentifier == self.ownPid || app.processIdentifier <= 0) return NO;
  if (app.terminated) return NO;
  return app.activationPolicy == NSApplicationActivationPolicyRegular ||
         app.activationPolicy == NSApplicationActivationPolicyAccessory;
}

- (AppObs *)observeApp:(NSRunningApplication *)app {
  if (!self.pinned || ![self manageableApp:app]) return nil;
  pid_t pid = app.processIdentifier;
  AppObs *obs = self.apps[@(pid)];
  if (!obs) {
    AXObserverRef observer = NULL;
    if (AXObserverCreate(pid, axCallback, &observer) != kAXErrorSuccess || !observer) return nil;
    obs = [AppObs new];
    obs.observer = observer;
    AXUIElementRef appEl = AXUIElementCreateApplication(pid);
    AXUIElementSetMessagingTimeout(appEl, kAXTimeout);
    obs.app = [[AXBox alloc] initWithRef:appEl];
    CFRelease(appEl);
    obs.windows = [NSMutableSet new];
    CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), kCFRunLoopCommonModes);
    self.apps[@(pid)] = obs;
  }
  if (!obs.appNotificationsOk) {
    void *refcon = (__bridge void *)self;
    AXError e1 = AXObserverAddNotification(obs.observer, obs.app.ref, kAXWindowCreatedNotification, refcon);
    AXObserverAddNotification(obs.observer, obs.app.ref, kAXFocusedWindowChangedNotification, refcon);
    AXObserverAddNotification(obs.observer, obs.app.ref, kAXMainWindowChangedNotification, refcon);
    obs.appNotificationsOk = (e1 == kAXErrorSuccess || e1 == kAXErrorNotificationAlreadyRegistered);
  }
  return obs;
}

- (void)registerWindow:(AXUIElementRef)win {
  pid_t pid = 0;
  if (AXUIElementGetPid(win, &pid) != kAXErrorSuccess) return;
  AppObs *obs = self.apps[@(pid)];
  if (!obs) obs = [self observeApp:[NSRunningApplication runningApplicationWithProcessIdentifier:pid]];
  if (!obs) return;
  CGWindowID wid = axWindowId(win);
  if (!wid || [obs.windows containsObject:@(wid)]) return;
  void *refcon = (__bridge void *)self;
  AXObserverAddNotification(obs.observer, win, kAXWindowMovedNotification, refcon);
  AXObserverAddNotification(obs.observer, win, kAXWindowResizedNotification, refcon);
  AXObserverAddNotification(obs.observer, win, kAXWindowDeminiaturizedNotification, refcon);
  AXObserverAddNotification(obs.observer, win, kAXUIElementDestroyedNotification, refcon);
  [obs.windows addObject:@(wid)];
}

- (void)forgetPid:(pid_t)pid {
  [self.apps removeObjectForKey:@(pid)];
  for (NSNumber *wid in self.tracked.allKeys) {
    if (self.tracked[wid].pid == pid) [self.tracked removeObjectForKey:wid];
  }
}

/** One queued task per app, so pinning (and Space changes) never stall the main thread. */
- (void)scanAllAsync {
  if (!self.pinned) return;
  __weak WM *weak = self;
  for (NSRunningApplication *app in [NSWorkspace sharedWorkspace].runningApplications) {
    if (![self manageableApp:app]) continue;
    dispatch_async(dispatch_get_main_queue(), ^{
      WM *wm = weak;
      if (!wm || !wm.pinned) return;
      [wm observeApp:app];
      [wm scanPid:app.processIdentifier];
    });
  }
}

- (void)scanPid:(pid_t)pid {
  if (!self.pinned || pid == self.ownPid) return;
  AppObs *obs = self.apps[@(pid)];
  if (!obs) return;
  CFArrayRef windows = NULL;
  if (AXUIElementCopyAttributeValue(obs.app.ref, kAXWindowsAttribute, (CFTypeRef *)&windows) != kAXErrorSuccess || !windows) return;
  for (CFIndex i = 0; i < CFArrayGetCount(windows); i++) {
    AXUIElementRef win = (AXUIElementRef)CFArrayGetValueAtIndex(windows, i);
    [self registerWindow:win];
    [self schedule:win after:0];
  }
  CFRelease(windows);
}

- (void)handle:(AXUIElementRef)el notification:(NSString *)note {
  if (!self.pinned) return;
  if ([note isEqualToString:(__bridge NSString *)kAXUIElementDestroyedNotification]) {
    for (NSNumber *wid in self.tracked.allKeys) {
      if (CFEqual(self.tracked[wid].window.ref, el)) [self.tracked removeObjectForKey:wid];
    }
    return;
  }
  if ([note isEqualToString:(__bridge NSString *)kAXWindowCreatedNotification]) {
    [self registerWindow:el];
    // New windows often position themselves a beat after creation; look again shortly.
    [self schedule:el after:0.05];
    [self schedule:el after:0.35];
    return;
  }
  if ([note isEqualToString:(__bridge NSString *)kAXFocusedWindowChangedNotification] ||
      [note isEqualToString:(__bridge NSString *)kAXMainWindowChangedNotification]) {
    [self registerWindow:el];
  }
  [self schedule:el after:0];
}

// ---- enforcement

/** Coalesce per window; defer while a mouse button is down (drags / live resize). */
- (void)schedule:(AXUIElementRef)win after:(double)delay {
  CGWindowID wid = axWindowId(win);
  if (!wid) return;
  if (self.pending[@(wid)] && delay == 0) return;
  AXBox *box = [[AXBox alloc] initWithRef:win];
  self.pending[@(wid)] = box;
  __weak WM *weak = self;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    [weak fire:@(wid) box:box];
  });
}

- (void)fire:(NSNumber *)wid box:(AXBox *)box {
  if (!self.pinned) return;
  if ([NSEvent pressedMouseButtons] & 1) {
    __weak WM *weak = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.06 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      [weak fire:wid box:box];
    });
    return;
  }
  if (self.pending[wid] == box) [self.pending removeObjectForKey:wid];
  [self enforce:box.ref];
}

- (BOOL)manageableWindow:(AXUIElementRef)win {
  NSString *subrole = axString(win, kAXSubroleAttribute);
  if (![subrole isEqualToString:(__bridge NSString *)kAXStandardWindowSubrole]) return NO;
  if (axBool(win, kAXMinimizedAttribute) == 1) return NO;
  if (axBool(win, CFSTR("AXFullScreen")) == 1) return NO;
  Boolean settable = false;
  if (AXUIElementIsAttributeSettable(win, kAXPositionAttribute, &settable) != kAXErrorSuccess || !settable) return NO;
  return YES;
}

/** Where a window overlapping the strip should go: shrink if that leaves it a sensible size,
 *  otherwise slide it out whole. Windows that mostly live on a neighboring display only get
 *  their spilled-over edge trimmed. */
- (CGRect)targetFor:(CGRect)f {
  CGRect S = self.strip, U = self.usable;
  if (self.side == StripRight) {
    if (CGRectGetMidX(f) > CGRectGetMaxX(S)) {  // on the display to the right
      CGFloat x = CGRectGetMaxX(S);
      return CGRectMake(x, f.origin.y, CGRectGetMaxX(f) - x, f.size.height);
    }
    CGFloat w = S.origin.x - f.origin.x;
    if (w >= kMinShrinkWidth && w >= f.size.width * 0.5) return CGRectMake(f.origin.x, f.origin.y, w, f.size.height);
    CGFloat x = MAX(U.origin.x, S.origin.x - f.size.width);
    return CGRectMake(x, f.origin.y, MIN(f.size.width, S.origin.x - x), f.size.height);
  }
  if (CGRectGetMidX(f) < S.origin.x) {  // on the display to the left
    return CGRectMake(f.origin.x, f.origin.y, S.origin.x - f.origin.x, f.size.height);
  }
  CGFloat x = CGRectGetMaxX(S);
  CGFloat w = CGRectGetMaxX(f) - x;
  if (w >= kMinShrinkWidth && w >= f.size.width * 0.5) return CGRectMake(x, f.origin.y, w, f.size.height);
  return CGRectMake(x, f.origin.y, MIN(f.size.width, CGRectGetMaxX(U) - x), f.size.height);
}

/** The app refused our size (minimum width): keep its size and slide it clear instead. */
- (CGRect)slideOut:(CGRect)f {
  CGRect S = self.strip, U = self.usable;
  if (self.side == StripRight) {
    CGFloat x = MAX(U.origin.x, S.origin.x - f.size.width);
    return CGRectMake(x, f.origin.y, f.size.width, f.size.height);
  }
  return CGRectMake(CGRectGetMaxX(S), f.origin.y, f.size.width, f.size.height);
}

- (CGRect)setFrame:(AXUIElementRef)win to:(CGRect)target pid:(pid_t)pid {
  CGRect cur = CGRectZero;
  axGetFrame(win, &cur);
  // Apps under "enhanced UI" (set by assistive tech) animate every frame change, which turns a
  // resize into a slow slide that fights us; switch it off around our change.
  AXUIElementRef app = AXUIElementCreateApplication(pid);
  int enhanced = axBool(app, CFSTR("AXEnhancedUserInterface"));
  if (enhanced == 1) AXUIElementSetAttributeValue(app, CFSTR("AXEnhancedUserInterface"), kCFBooleanFalse);
  BOOL sizeChange = fabs(cur.size.width - target.size.width) >= 1 || fabs(cur.size.height - target.size.height) >= 1;
  BOOL posChange = fabs(cur.origin.x - target.origin.x) >= 1 || fabs(cur.origin.y - target.origin.y) >= 1;
  // size → position → size: shrinking first lets the move land; the second size covers apps
  // that clamp size to the screen edge they were on.
  if (sizeChange) axSetSize(win, target.size);
  if (posChange) axSetPosition(win, target.origin);
  if (sizeChange) axSetSize(win, target.size);
  if (enhanced == 1) AXUIElementSetAttributeValue(app, CFSTR("AXEnhancedUserInterface"), kCFBooleanTrue);
  CFRelease(app);
  CGRect actual = target;
  axGetFrame(win, &actual);
  return actual;
}

- (void)enforce:(AXUIElementRef)win {
  if (!self.pinned) return;
  pid_t pid = 0;
  if (AXUIElementGetPid(win, &pid) != kAXErrorSuccess || pid == self.ownPid) return;
  if (![self manageableWindow:win]) return;
  CGRect f;
  if (!axGetFrame(win, &f)) return;
  if (!overlapsStrip(f, self.strip)) return;

  CGWindowID wid = axWindowId(win);
  Tracked *t = wid ? self.tracked[@(wid)] : nil;
  if (!t || !nearlyEqual(f, t.applied)) {
    // First time, or you've placed it since we last did: this is the frame to give back.
    t = [Tracked new];
    t.window = [[AXBox alloc] initWithRef:win];
    t.pid = pid;
    t.original = f;
    if (wid) self.tracked[@(wid)] = t;
  }

  CGRect target = [self targetFor:f];
  CGRect actual = [self setFrame:win to:target pid:pid];
  if (overlapsStrip(actual, self.strip)) actual = [self setFrame:win to:[self slideOut:actual] pid:pid];
  t.applied = actual;
  self.adjustments++;
  NSString *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid].localizedName ?: @"?";
  [self log:@"adjust %@ #%u %@ -> %@%@", app, wid, rectStr(f), rectStr(actual),
                overlapsStrip(actual, self.strip) ? @" (still overlaps)" : @""];
}

/** Enforce now, synchronously (no scheduling): every manageable window, or one app's. */
- (NSUInteger)sweepPid:(pid_t)only {
  if (!self.pinned) return 0;
  NSUInteger before = self.adjustments;
  for (NSRunningApplication *app in [NSWorkspace sharedWorkspace].runningApplications) {
    if (![self manageableApp:app]) continue;
    if (only && app.processIdentifier != only) continue;
    AXUIElementRef appEl = AXUIElementCreateApplication(app.processIdentifier);
    AXUIElementSetMessagingTimeout(appEl, kAXTimeout);
    CFArrayRef windows = NULL;
    if (AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute, (CFTypeRef *)&windows) == kAXErrorSuccess && windows) {
      for (CFIndex i = 0; i < CFArrayGetCount(windows); i++) [self enforce:(AXUIElementRef)CFArrayGetValueAtIndex(windows, i)];
      CFRelease(windows);
    }
    CFRelease(appEl);
  }
  return self.adjustments - before;
}

// ---- introspection

- (NSArray<NSDictionary *> *)windowsSnapshot {
  NSMutableArray *out = [NSMutableArray new];
  for (NSRunningApplication *app in [NSWorkspace sharedWorkspace].runningApplications) {
    if (app.activationPolicy != NSApplicationActivationPolicyRegular) continue;
    AXUIElementRef appEl = AXUIElementCreateApplication(app.processIdentifier);
    AXUIElementSetMessagingTimeout(appEl, kAXTimeout);
    CFArrayRef windows = NULL;
    if (AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute, (CFTypeRef *)&windows) == kAXErrorSuccess && windows) {
      for (CFIndex i = 0; i < CFArrayGetCount(windows); i++) {
        AXUIElementRef win = (AXUIElementRef)CFArrayGetValueAtIndex(windows, i);
        CGRect f = CGRectZero;
        axGetFrame(win, &f);
        [out addObject:@{
          @"app" : app.localizedName ?: @"?",
          @"pid" : @(app.processIdentifier),
          @"id" : @(axWindowId(win)),
          @"title" : axString(win, kAXTitleAttribute) ?: @"",
          @"subrole" : axString(win, kAXSubroleAttribute) ?: @"",
          @"x" : @(f.origin.x), @"y" : @(f.origin.y), @"width" : @(f.size.width), @"height" : @(f.size.height),
          @"overlaps" : @((BOOL)(self.pinned && overlapsStrip(f, self.strip))),
        }];
      }
      CFRelease(windows);
    }
    CFRelease(appEl);
  }
  return out;
}

@end

// ---------------------------------------------------------------- N-API surface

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
  bool sweep = true;
  napi_value v;
  bool has = false;
  if (napi_has_named_property(env, argv[0], "sweep", &has) == napi_ok && has &&
      napi_get_named_property(env, argv[0], "sweep", &v) == napi_ok)
    napi_get_value_bool(env, v, &sweep);
  [wm() pinStrip:rectProp(env, argv[0], "strip") usable:rectProp(env, argv[0], "usable") sweep:sweep];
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

/** sweep(pid?): number — enforce immediately; returns how many windows were adjusted. */
static napi_value Sweep(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  int32_t pid = 0;
  if (argc > 0) napi_get_value_int32(env, argv[0], &pid);
  return toJs(env, @([wm() sweepPid:(pid_t)pid]));
}

/** place(pid, rect) — test/debug aid: set the frame of an app's first standard window. */
static napi_value Place(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 2) return NULL;
  int32_t pid = 0;
  napi_get_value_int32(env, argv[0], &pid);
  CGRect r = CGRectMake(numProp(env, argv[1], "x"), numProp(env, argv[1], "y"), numProp(env, argv[1], "width"), numProp(env, argv[1], "height"));
  AXUIElementRef appEl = AXUIElementCreateApplication(pid);
  CFArrayRef windows = NULL;
  BOOL ok = NO;
  if (AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute, (CFTypeRef *)&windows) == kAXErrorSuccess && windows) {
    for (CFIndex i = 0; i < CFArrayGetCount(windows) && !ok; i++) {
      AXUIElementRef win = (AXUIElementRef)CFArrayGetValueAtIndex(windows, i);
      if (![axString(win, kAXSubroleAttribute) isEqualToString:(__bridge NSString *)kAXStandardWindowSubrole]) continue;
      axSetSize(win, r.size);
      axSetPosition(win, r.origin);
      axSetSize(win, r.size);
      ok = YES;
    }
    CFRelease(windows);
  }
  CFRelease(appEl);
  return toJs(env, @(ok));
}

/** yieldKey() — give keyboard focus back to the app underneath without the panel ever leaving
 *  the screen (any order-out shows as a blink). Deactivating our app makes macOS hand
 *  activation, and key focus with it, back to the previously active app. If we aren't active
 *  (the panel became key from a click, which a non-activating panel allows), activate first and
 *  deactivate once that has landed; activation is asynchronous, so doing both at once races.
 *  Accessory apps have no menu bar, so the brief activation shows nothing. */
static id gActivationToken = nil;

static napi_value YieldKey(napi_env env, napi_callback_info info) {
  (void)info;
  if (NSApp.isActive) {
    [NSApp deactivate];
    return toJs(env, @"deactivate");
  }
  NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
  if (gActivationToken) [nc removeObserver:gActivationToken];
  gActivationToken = [nc addObserverForName:NSApplicationDidBecomeActiveNotification object:nil
      queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *n) {
        (void)n;
        [nc removeObserver:gActivationToken];
        gActivationToken = nil;
        [NSApp deactivate];
      }];
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
  [NSApp activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
  // Never leave the observer dangling if activation doesn't come.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    if (!gActivationToken) return;
    [nc removeObserver:gActivationToken];
    gActivationToken = nil;
    [NSApp deactivate];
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

/** fullscreenSpace(displayId) — is that display showing an app's fullscreen Space right now? */
static napi_value FullscreenSpace(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  uint32_t display = CGMainDisplayID();
  double d = 0;
  if (argc >= 1 && napi_get_value_double(env, argv[0], &d) == napi_ok && d > 0) display = (uint32_t)d;
  int fs = spaceIsFullscreen(display);
  NSString *how = @"spaces";
  if (fs < 0) {
    fs = frontmostIsFullscreen();
    how = @"ax";
  }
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

/** hasKey() — is one of our windows the key window (receiving the keyboard)? Electron's own
 *  isFocused() misses a non-activating panel made key by a click. */
static napi_value HasKey(napi_env env, napi_callback_info info) {
  (void)info;
  BOOL key = NO;
  for (NSWindow *w in NSApp.windows) key = key || w.isKeyWindow;
  return toJs(env, @(key));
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

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"trusted", NULL, Trusted, NULL, NULL, NULL, napi_default, NULL},
      {"modifierFlags", NULL, ModifierFlags, NULL, NULL, NULL, napi_default, NULL},
      {"pin", NULL, Pin, NULL, NULL, NULL, napi_default, NULL},
      {"unpin", NULL, Unpin, NULL, NULL, NULL, napi_default, NULL},
      {"sweep", NULL, Sweep, NULL, NULL, NULL, napi_default, NULL},
      {"place", NULL, Place, NULL, NULL, NULL, napi_default, NULL},
      {"hasKey", NULL, HasKey, NULL, NULL, NULL, napi_default, NULL},
      {"panelBehavior", NULL, PanelBehavior, NULL, NULL, NULL, napi_default, NULL},
      {"fullscreenSpace", NULL, FullscreenSpace, NULL, NULL, NULL, napi_default, NULL},
      {"keyState", NULL, KeyState, NULL, NULL, NULL, napi_default, NULL},
      {"yieldKey", NULL, YieldKey, NULL, NULL, NULL, napi_default, NULL},
      {"status", NULL, Status, NULL, NULL, NULL, napi_default, NULL},
      {"windows", NULL, Windows, NULL, NULL, NULL, napi_default, NULL},
      {"drainLog", NULL, DrainLog, NULL, NULL, NULL, napi_default, NULL},
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
