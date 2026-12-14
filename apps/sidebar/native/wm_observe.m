// Observation is event-driven: one AXObserver per app (window created / focus / main window
// changed) plus per-window moved / resized / deminiaturized / destroyed, and NSWorkspace
// launches, terminations, activations, and Space changes for rescans. All of it runs on the
// Accessibility thread (axloop.m): AX callbacks arrive there, and NSWorkspace's (on main) are
// handed there at once, so there is no locking.
#import "wm.h"

@interface WM (ObserveInternal)
- (void)handle:(AXUIElementRef)el notification:(NSString *)note;
@end

static void axCallback(AXObserverRef observer, AXUIElementRef element, CFStringRef notification, void *refcon) {
  (void)observer;
  @autoreleasepool {
    WM *wm = (__bridge WM *)refcon;
    [wm handle:element notification:(__bridge NSString *)notification];
  }
}

@implementation WM (Observe)

- (void)startWorkspaceObservers {
  if (self.workspaceTokens.count) return;  // registered once, kept while unpinned
  NSNotificationCenter *nc = [NSWorkspace sharedWorkspace].notificationCenter;
  __weak WM *weak = self;
  // NSWorkspace tells main; the work is handed to the Accessibility thread at once.
  void (^on)(NSNotificationName, NSString *, void (^)(NSRunningApplication *)) =
      ^(NSNotificationName name, NSString *what, void (^f)(NSRunningApplication *)) {
        [self.workspaceTokens addObject:[nc addObserverForName:name object:nil queue:NSOperationQueue.mainQueue
                                                    usingBlock:^(NSNotification *n) {
                                                      NSRunningApplication *app = n.userInfo[NSWorkspaceApplicationKey];
                                                      axAsync([NSString stringWithFormat:@"%@ %@", what, app.localizedName ?: @""], ^{
                                                        f(app);
                                                      });
                                                    }]];
      };
  on(NSWorkspaceDidLaunchApplicationNotification, @"launch", ^(NSRunningApplication *app) {
    if (!app) return;
    // A fresh app may not answer AX yet: try now and again shortly.
    [weak observeApp:app];
    for (NSNumber *after in @[ @0.6, @2.0 ])
      axAfter(after.doubleValue, [@"launch " stringByAppendingString:app.localizedName ?: @""], ^{
        [weak observeApp:app];
        [weak scanPid:app.processIdentifier];
      });
  });
  on(NSWorkspaceDidTerminateApplicationNotification, @"quit", ^(NSRunningApplication *app) {
    if (app) [weak forgetPid:app.processIdentifier];
  });
  on(NSWorkspaceDidActivateApplicationNotification, @"activate", ^(NSRunningApplication *app) {
    if (!app) return;
    [weak observeApp:app];
    [weak scanPid:app.processIdentifier];
  });
  on(NSWorkspaceActiveSpaceDidChangeNotification, @"space", ^(NSRunningApplication *app) {
    (void)app;
    // Windows on the new Space only become visible to AX once we're there.
    [weak scanAllAsync];
    axAfter(0.4, @"space", ^{
      [weak scanAllAsync];
    });
  });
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
    CFRunLoopAddSource(axLoop(), AXObserverGetRunLoopSource(observer), kCFRunLoopCommonModes);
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

/** One queued task per app, so pinning (and Space changes) take turns with everything else on
 *  the Accessibility thread, and a slow app is named in the log. */
- (void)scanAllAsync {
  if (!self.pinned) return;
  __weak WM *weak = self;
  for (NSRunningApplication *app in [NSWorkspace sharedWorkspace].runningApplications) {
    if (![self manageableApp:app]) continue;
    axAsync([@"scan " stringByAppendingString:app.localizedName ?: @"?"], ^{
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
    pid_t pid = 0;
    if (AXUIElementGetPid(el, &pid) == kAXErrorSuccess) {
      AppObs *obs = self.apps[@(pid)];
      if (obs) {
        AXObserverRemoveNotification(obs.observer, el, kAXWindowMovedNotification);
        AXObserverRemoveNotification(obs.observer, el, kAXWindowResizedNotification);
        AXObserverRemoveNotification(obs.observer, el, kAXWindowDeminiaturizedNotification);
        AXObserverRemoveNotification(obs.observer, el, kAXUIElementDestroyedNotification);
        CGWindowID wid = axWindowId(el);
        if (wid) [obs.windows removeObject:@(wid)];
      }
    }
    for (NSNumber *wid in self.tracked.allKeys) {
      if (CFEqual(self.tracked[wid].window.ref, el)) {
        pid_t tpid = self.tracked[wid].pid;
        [self.apps[@(tpid)].windows removeObject:wid];
        [self.tracked removeObjectForKey:wid];
      }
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

@end
