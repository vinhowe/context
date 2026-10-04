// Is a display showing an app's fullscreen Space?
#pragma once
#import <AppKit/AppKit.h>

/** 1 fullscreen, 0 not; `how` says which check answered ("spaces", or "ax" as the fallback). */
int sidebarFullscreen(CGDirectDisplayID display, NSString *__autoreleasing *how);
