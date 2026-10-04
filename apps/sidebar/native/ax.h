// Accessibility helpers shared by the window manager: reading and setting window frames and
// attributes, with a short messaging timeout so a hung app can't stall the main thread.
#pragma once
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

/** Seconds; a hung app must not stall us. */
static const double kAXTimeout = 0.25;

BOOL axGetFrame(AXUIElementRef win, CGRect *out);
void axSetSize(AXUIElementRef win, CGSize s);
void axSetPosition(AXUIElementRef win, CGPoint p);
NSString *axString(AXUIElementRef el, CFStringRef attr);
/** -1 unknown, 0/1 */
int axBool(AXUIElementRef el, CFStringRef attr);
CGWindowID axWindowId(AXUIElementRef win);
BOOL nearlyEqual(CGRect a, CGRect b);
BOOL overlapsStrip(CGRect f, CGRect strip);
NSString *rectStr(CGRect r);

/** Retains an AX element for use from blocks / collections. */
@interface AXBox : NSObject
@property(nonatomic, readonly) AXUIElementRef ref;
- (instancetype)initWithRef:(AXUIElementRef)ref;
@end
