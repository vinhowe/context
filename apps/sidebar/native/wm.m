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
//
// Split by concern: this file is the manager's life cycle; wm_observe.m watches apps and windows;
// wm_enforce.m moves windows out of the strip; ax.m wraps Accessibility; spaces.m tells when a
// fullscreen app's Space is showing; addon.m is the Node API.

#import "wm.h"

static const NSUInteger kLogCap = 400;

@implementation Tracked
@end

@implementation AppObs
- (void)dealloc {
  if (_observer) {
    CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(_observer), kCFRunLoopCommonModes);
    CFRelease(_observer);
  }
}
@end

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

- (void)pinStrip:(CGRect)strip usable:(CGRect)usable {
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

@end
