// Concentric window corner radius override for macOS 26 (Tahoe) and later.
//
// Electron windows with custom top-left chrome (the sidebar's 8pt-inset 14pt floating pods -> 22pt,
// and hiddenInset windows with 12pt-inset 6pt-radius traffic lights -> 18pt) need a window corner
// radius matching `R_outer = inset + R_inner` so nested corners stay visually concentric.
#import <AppKit/AppKit.h>
#import <objc/message.h>
#import <objc/runtime.h>

static char kCornerRadiusKey;

typedef CGFloat (*CornerRadiusIMP)(id, SEL);
static CornerRadiusIMP gOrigThemeGetCachedCornerRadius = NULL;
static CornerRadiusIMP gOrigNextStepCornerRadius = NULL;

// Override -_getCachedWindowCornerRadius rather than -_cornerRadius because the
// latter does fullscreen checks before calling down to the former, and other
// methods (-_topCornerSize, -_bottomCornerSize) also depend on
// _getCachedWindowCornerRadius.
static CGFloat swizzled_themeGetCachedWindowCornerRadius(id self, SEL _cmd) {
  if (@available(macOS 26, *)) {
    NSNumber *custom = objc_getAssociatedObject(self, &kCornerRadiusKey);
    if (custom != nil) {
      return (CGFloat)custom.doubleValue;
    }
  }
  return gOrigThemeGetCachedCornerRadius ? gOrigThemeGetCachedCornerRadius(self, _cmd) : 0.0;
}

static CGFloat swizzled_nextStepCornerRadius(id self, SEL _cmd) {
  if (@available(macOS 26, *)) {
    NSNumber *custom = objc_getAssociatedObject(self, &kCornerRadiusKey);
    if (custom != nil) {
      return (CGFloat)custom.doubleValue;
    }
  }
  return gOrigNextStepCornerRadius ? gOrigNextStepCornerRadius(self, _cmd) : 0.0;
}

static void installCornerSwizzlesOnce(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    Class themeClass = NSClassFromString(@"NSThemeFrame");
    SEL cachedSel = NSSelectorFromString(@"_getCachedWindowCornerRadius");
    if (themeClass) {
      Method m = class_getInstanceMethod(themeClass, cachedSel);
      if (m) {
        gOrigThemeGetCachedCornerRadius =
            (CornerRadiusIMP)method_setImplementation(m, (IMP)swizzled_themeGetCachedWindowCornerRadius);
      }
    }
    Class nextStepClass = NSClassFromString(@"NSNextStepFrame");
    SEL radiusSel = NSSelectorFromString(@"_cornerRadius");
    if (nextStepClass) {
      Method m = class_getInstanceMethod(nextStepClass, radiusSel);
      if (m) {
        gOrigNextStepCornerRadius = (CornerRadiusIMP)method_setImplementation(m, (IMP)swizzled_nextStepCornerRadius);
      }
    }
  });
}

/** Set a custom concentric corner radius (in points, macOS 26+) on `win`'s frame view. */
BOOL setWindowCornerRadius(NSWindow *win, CGFloat radius) {
  if (!win || radius <= 0.0) return NO;
  NSView *frameView = win.contentView.superview;
  if (!frameView) return NO;
  installCornerSwizzlesOnce();
  objc_setAssociatedObject(frameView, &kCornerRadiusKey, @(radius), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  SEL frameMaskChanged = NSSelectorFromString(@"windowCornerMaskChanged");
  if ([frameView respondsToSelector:frameMaskChanged]) {
    ((void (*)(id, SEL))objc_msgSend)(frameView, frameMaskChanged);
  }
  SEL winMaskChanged = NSSelectorFromString(@"_cornerMaskChanged");
  if ([win respondsToSelector:winMaskChanged]) {
    ((void (*)(id, SEL))objc_msgSend)(win, winMaskChanged);
  }
  [frameView setNeedsLayout:YES];
  [frameView setNeedsDisplay:YES];
  [win invalidateShadow];
  return YES;
}
