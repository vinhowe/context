// Observation is event-driven: one AXObserver per app (window created / focus / main window
// changed) plus per-window moved / resized / deminiaturized / destroyed, and NSWorkspace
// launches, terminations, activations, and Space changes for rescans. All callbacks run on the
// main run loop (Electron's main process thread), so there is no locking.
#import "wm.h"

@interface WM (ObserveInternal)
- (void)handle:(AXUIElementRef)el notification:(NSString *)note;
@end

static void axCallback(AXObserverRef observer, AXUIElementRef element, CFStringRef notification, void *refcon) {
  (void)observer;
  WM *wm = (__bridge WM *)refcon;
  [wm handle:element notification:(__bridge NSString *)notification];
}

@implementation WM (Observe)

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

@end
