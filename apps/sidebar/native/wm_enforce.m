// Enforcement: windows that overlap the strip get their edge pulled back to it (shrink), or,
// when shrinking would squash them (or the app refuses the size), get slid out whole (move). Windows
// reaching down into the room kept along the bottom (for the tasks' bubbles: the usable area ends
// above it) get their bottom edge pulled up the same way, or are lifted whole.
// It waits for the mouse to come up, so live drags and resizes are never fought mid-gesture. It all
// runs on the Accessibility thread (axloop.m); each window's turn is named in the log if slow.
#import "wm.h"

static const CGFloat kMinShrinkWidth = 360;   // never squash a window narrower than this
static const CGFloat kMinShrinkHeight = 200;  // nor shorter than this

@implementation WM (Enforce)

// ---- enforcement

/** Coalesce per window; defer while a mouse button is down (drags / live resize). */
- (void)schedule:(AXUIElementRef)win after:(double)delay {
  CGWindowID wid = axWindowId(win);
  if (!wid) return;
  if (self.pending[@(wid)] && delay == 0) return;
  AXBox *box = [[AXBox alloc] initWithRef:win];
  self.pending[@(wid)] = box;
  pid_t pid = 0;
  AXUIElementGetPid(win, &pid);
  NSString *what = [NSString stringWithFormat:@"enforce %@ #%u", [self nameOf:pid], wid];
  __weak WM *weak = self;
  axAfter(delay, what, ^{
    [weak fire:wid box:box what:what];
  });
}

- (void)fire:(CGWindowID)wid box:(AXBox *)box what:(NSString *)what {
  if (!self.pinned) return;
  // (Any thread: AppKit's pressedMouseButtons is main's.)
  if (CGEventSourceButtonState(kCGEventSourceStateCombinedSessionState, kCGMouseButtonLeft)) {
    __weak WM *weak = self;
    axAfter(0.06, what, ^{
      [weak fire:wid box:box what:what];
    });
    return;
  }
  if (self.pending[@(wid)] == box) [self.pending removeObjectForKey:@(wid)];
  [self enforce:box.ref wid:wid];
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

/** Does the window reach down into the room along the bottom (on this display)? */
- (BOOL)reachesFloor:(CGRect)f {
  CGRect U = self.usable;
  BOOL here = CGRectGetMidX(f) >= U.origin.x && CGRectGetMidX(f) <= CGRectGetMaxX(U) && f.origin.y < CGRectGetMaxY(U);
  return here && CGRectGetMaxY(f) > CGRectGetMaxY(U) + 1;
}

/** Its bottom edge pulled up to the room along the bottom, or (too short then) lifted whole. */
- (CGRect)aboveFloor:(CGRect)f {
  CGFloat floor = CGRectGetMaxY(self.usable);
  if (CGRectGetMaxY(f) <= floor + 1) return f;
  CGFloat h = floor - f.origin.y;
  if (h >= kMinShrinkHeight) return CGRectMake(f.origin.x, f.origin.y, f.size.width, h);
  CGFloat y = MAX(self.usable.origin.y, floor - f.size.height);
  return CGRectMake(f.origin.x, y, f.size.width, MIN(f.size.height, floor - y));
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

- (void)enforce:(AXUIElementRef)win wid:(CGWindowID)wid {
  if (!self.pinned) return;
  pid_t pid = 0;
  if (AXUIElementGetPid(win, &pid) != kAXErrorSuccess || pid == self.ownPid) return;
  // Where it is first (two calls into the app): most windows are clear of the strip, and then
  // that's all it costs; whether it's a window to manage takes four more.
  CGRect f;
  if (!axGetFrame(win, &f)) return;
  BOOL inStrip = overlapsStrip(f, self.strip);
  if (!inStrip && ![self reachesFloor:f]) return;
  if (![self manageableWindow:win]) return;

  Tracked *t = wid ? self.tracked[@(wid)] : nil;
  if (!t || !nearlyEqual(f, t.applied)) {
    // First time, or you've placed it since we last did: this is the frame to give back.
    t = [Tracked new];
    t.window = [[AXBox alloc] initWithRef:win];
    t.pid = pid;
    t.original = f;
    if (wid) self.tracked[@(wid)] = t;
  }

  CGRect target = [self aboveFloor:inStrip ? [self targetFor:f] : f];
  CGRect actual = [self setFrame:win to:target pid:pid];
  if (overlapsStrip(actual, self.strip)) actual = [self setFrame:win to:[self slideOut:actual] pid:pid];
  t.applied = actual;
  self.adjustments++;
  [self log:@"adjust %@ #%u %@ -> %@%@", [self nameOf:pid], wid, rectStr(f), rectStr(actual),
                overlapsStrip(actual, self.strip) ? @" (still overlaps)" : @""];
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
