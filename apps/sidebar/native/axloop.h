// The Accessibility thread: every call into another app (reading and setting its windows,
// watching them, Notification Center's banners) runs here, never on Electron's main thread, so a
// slow app can't hold the sidebar's keys up (see axloop.m).
#pragma once
#import <Foundation/Foundation.h>

/** The thread's run loop, for AXObserver sources. */
CFRunLoopRef axLoop(void);
/** Run `block` on the Accessibility thread, after anything queued before it; `what` names it in
 *  the log if it's slow. */
void axAsync(NSString *what, void (^block)(void));
/** The same, `secs` from now. */
void axAfter(double secs, NSString *what, void (^block)(void));
/** Run `block` there and wait for it, at most `secs` (whether it finished). For rare calls only:
 *  quitting, starting up, and debugging. */
BOOL axSync(double secs, void (^block)(void));
/** Anything over this long (seconds) on the Accessibility thread is logged, named. */
static const double kAXSlowSecs = 0.1;
/** Into the window manager's log (wm.m; drained to the app's log by main). Any thread. */
void wmNote(NSString *line);
