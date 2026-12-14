// The Accessibility thread (see axloop.h). One thread with its own run loop: AXObserver
// callbacks arrive on it, and blocks queued with axAsync / axAfter run on it in order, so the
// window manager's state is only ever touched from here and needs no locks. Each block is timed:
// one that takes longer than kAXSlowSecs is logged with its name, so a slow app is named.
#import "axloop.h"

static CFRunLoopRef gLoop = NULL;

static void start(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    dispatch_semaphore_t ready = dispatch_semaphore_create(0);
    NSThread *t = [[NSThread alloc] initWithBlock:^{
      gLoop = CFRunLoopGetCurrent();
      CFRetain(gLoop);
      // A source that never fires keeps the run loop running while nothing else is in it.
      CFRunLoopSourceContext ctx = {0};
      CFRunLoopSourceRef keep = CFRunLoopSourceCreate(NULL, 0, &ctx);
      CFRunLoopAddSource(gLoop, keep, kCFRunLoopCommonModes);
      dispatch_semaphore_signal(ready);
      // Drain an autorelease pool after every run-loop source/timer turn so AXObserver callbacks
      // and ObjC temporaries never accumulate permanently on this long-lived thread.
      for (;;) {
        @autoreleasepool {
          CFRunLoopRunInMode(kCFRunLoopDefaultMode, 1e10, true);
        }
      }
    }];
    t.name = @"accessibility";
    t.qualityOfService = NSQualityOfServiceUserInteractive;
    [t start];
    dispatch_semaphore_wait(ready, DISPATCH_TIME_FOREVER);
  });
}

CFRunLoopRef axLoop(void) {
  start();
  return gLoop;
}

void axAsync(NSString *what, void (^block)(void)) {
  CFRunLoopRef loop = axLoop();
  CFRunLoopPerformBlock(loop, kCFRunLoopCommonModes, ^{
    @autoreleasepool {
      NSTimeInterval t0 = NSProcessInfo.processInfo.systemUptime;
      block();
      NSTimeInterval took = NSProcessInfo.processInfo.systemUptime - t0;
      if (took >= kAXSlowSecs) wmNote([NSString stringWithFormat:@"slow %@ %.0fms", what, took * 1000]);
    }
  });
  CFRunLoopWakeUp(loop);
}

void axAfter(double secs, NSString *what, void (^block)(void)) {
  if (secs <= 0) {
    axAsync(what, block);
    return;
  }
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(secs * NSEC_PER_SEC)),
                 dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
                   axAsync(what, block);
                 });
}

BOOL axSync(double secs, void (^block)(void)) {
  if (CFRunLoopGetCurrent() == axLoop()) {
    block();
    return YES;
  }
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  axAsync(@"sync", ^{
    block();
    dispatch_semaphore_signal(done);
  });
  return dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(secs * NSEC_PER_SEC))) == 0;
}
