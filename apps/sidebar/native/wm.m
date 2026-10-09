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
// launches, terminations, activations, and Space changes for rescans. All of it, and every call
// into another app, runs on the Accessibility thread (axloop.m), never Electron's main thread: a
// slow app (resizing a Chrome window over AX is slow) can't hold the sidebar's keys up. The
// manager's state is only touched there, so there is no locking (but the log, any thread).
//
// On unpin, windows we moved are restored to where they were, unless you've moved them since.
//
// Split by concern: this file is the manager's life cycle; wm_observe.m watches apps and windows;
// wm_enforce.m moves windows out of the strip; ax.m wraps Accessibility; spaces.m tells when a
// fullscreen app's Space is showing; addon.m is the Node API.

#import "wm.h"

static const NSUInteger kLogCap = 400;
static WM *gLogTo = nil;

void wmNote(NSString *line) {
  [gLogTo log:@"%@", line];
}

@implementation Tracked
@end

@implementation AppObs
- (void)dealloc {
  if (_observer) {
    CFRunLoopRemoveSource(axLoop(), AXObserverGetRunLoopSource(_observer), kCFRunLoopCommonModes);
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
    gLogTo = self;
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
  @synchronized(self.logLines) {
    [self.logLines addObject:stamped];
    if (self.logLines.count > kLogCap) [self.logLines removeObjectsInRange:NSMakeRange(0, self.logLines.count - kLogCap)];
  }
}

- (NSArray<NSString *> *)drainLog {
  @synchronized(self.logLines) {
    NSArray *out = [self.logLines copy];
    [self.logLines removeAllObjects];
    return out;
  }
}

- (NSString *)nameOf:(pid_t)pid {
  return [NSRunningApplication runningApplicationWithProcessIdentifier:pid].localizedName ?: @"?";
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

- (NSUInteger)unpinRestoring:(BOOL)restore now:(BOOL)now {
  if (!self.pinned) return 0;
  self.pinned = NO;
  NSArray<Tracked *> *toRestore = restore ? self.tracked.allValues : @[];
  [self.tracked removeAllObjects];
  [self.pending removeAllObjects];
  // App observers and workspace observers stay registered while unpinned (every handler checks
  // `pinned`), so pinning again doesn't rebuild ~80 of them. Windows are given back one per
  // queued task (a re-pin in between cancels the rest), or as the app quits, all at once.
  __weak WM *weak = self;
  for (Tracked *t in toRestore) {
    void (^give)(void) = ^{
      WM *wm = weak;
      if (!wm || wm.pinned) return;
      CGRect at;
      if (!axGetFrame(t.window.ref, &at)) return;
      if (!nearlyEqual(at, t.applied)) return;  // you've moved it since; leave it
      [wm setFrame:t.window.ref to:t.original pid:t.pid];
    };
    if (now) give();
    else axAsync([@"restore " stringByAppendingString:[self nameOf:t.pid]], give);
  }
  [self log:@"unpin restoring=%lu", (unsigned long)toRestore.count];
  return toRestore.count;
}

@end
