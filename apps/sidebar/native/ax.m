#import "ax.h"

// Private but long-stable (yabai, AltTab, Rectangle all rely on it): AX element → CGWindowID.
extern AXError _AXUIElementGetWindow(AXUIElementRef element, CGWindowID *identifier);

BOOL axGetFrame(AXUIElementRef win, CGRect *out) {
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

void axSetSize(AXUIElementRef win, CGSize s) {
  AXValueRef v = AXValueCreate(kAXValueCGSizeType, &s);
  AXUIElementSetAttributeValue(win, kAXSizeAttribute, v);
  CFRelease(v);
}

void axSetPosition(AXUIElementRef win, CGPoint p) {
  AXValueRef v = AXValueCreate(kAXValueCGPointType, &p);
  AXUIElementSetAttributeValue(win, kAXPositionAttribute, v);
  CFRelease(v);
}

NSString *axString(AXUIElementRef el, CFStringRef attr) {
  CFTypeRef v = NULL;
  if (AXUIElementCopyAttributeValue(el, attr, &v) != kAXErrorSuccess || !v) return nil;
  NSString *s = nil;
  if (CFGetTypeID(v) == CFStringGetTypeID()) s = [(__bridge NSString *)v copy];
  CFRelease(v);
  return s;
}

int axBool(AXUIElementRef el, CFStringRef attr) {
  CFTypeRef v = NULL;
  if (AXUIElementCopyAttributeValue(el, attr, &v) != kAXErrorSuccess || !v) return -1;
  int out = -1;
  if (CFGetTypeID(v) == CFBooleanGetTypeID()) out = CFBooleanGetValue((CFBooleanRef)v) ? 1 : 0;
  CFRelease(v);
  return out;
}

CGWindowID axWindowId(AXUIElementRef win) {
  CGWindowID wid = 0;
  if (_AXUIElementGetWindow(win, &wid) != kAXErrorSuccess) return 0;
  return wid;
}

BOOL nearlyEqual(CGRect a, CGRect b) {
  return fabs(a.origin.x - b.origin.x) < 2 && fabs(a.origin.y - b.origin.y) < 2 &&
         fabs(a.size.width - b.size.width) < 2 && fabs(a.size.height - b.size.height) < 2;
}

BOOL overlapsStrip(CGRect f, CGRect strip) {
  CGRect i = CGRectIntersection(f, strip);
  return !CGRectIsNull(i) && i.size.width >= 1 && i.size.height >= 1;
}

NSString *rectStr(CGRect r) {
  return [NSString stringWithFormat:@"%.0f,%.0f %.0fx%.0f", r.origin.x, r.origin.y, r.size.width, r.size.height];
}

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
