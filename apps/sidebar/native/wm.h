// The pinned-strip window manager (see wm.m for what it does and how).
#pragma once
#import "ax.h"
#import "axloop.h"

/** A window we've adjusted: where it was, and what we last set. */
@interface Tracked : NSObject
@property(nonatomic, strong) AXBox *window;
@property(nonatomic) pid_t pid;
@property(nonatomic) CGRect original;
@property(nonatomic) CGRect applied;
@end

/** One app's observer and the windows already registered on it. */
@interface AppObs : NSObject
@property(nonatomic) AXObserverRef observer;
@property(nonatomic, strong) AXBox *app;
@property(nonatomic, strong) NSMutableSet<NSNumber *> *windows;
@property(nonatomic) BOOL appNotificationsOk;
@end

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
- (void)log:(NSString *)fmt, ... NS_FORMAT_FUNCTION(1, 2);
- (void)pinStrip:(CGRect)strip usable:(CGRect)usable;
/** Stop; put moved windows back (`restore`), each in its own queued task, or (`now`, as the app
 *  quits) all of them before returning. */
- (NSUInteger)unpinRestoring:(BOOL)restore now:(BOOL)now;
/** The log so far, emptied. Any thread. */
- (NSArray<NSString *> *)drainLog;
@end

/** Which apps and windows to watch, and reacting to what they do (wm_observe.m). */
@interface WM (Observe)
- (void)startWorkspaceObservers;
- (AppObs *)observeApp:(NSRunningApplication *)app;
- (void)scanAllAsync;
- (void)scanPid:(pid_t)pid;
@end

/** Keeping windows out of the strip, and putting them back (wm_enforce.m). */
@interface WM (Enforce)
- (void)schedule:(AXUIElementRef)win after:(double)delay;
/** An app's name, for the log (cheap: no call into the app). */
- (NSString *)nameOf:(pid_t)pid;
- (CGRect)setFrame:(AXUIElementRef)win to:(CGRect)target pid:(pid_t)pid;
- (NSArray<NSDictionary *> *)windowsSnapshot;
@end
