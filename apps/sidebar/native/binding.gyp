{
  "targets": [{
    "target_name": "wm",
    "sources": ["addon.m", "axloop.m", "banners.m", "corners.m", "js.m", "ax.m", "spaces.m", "taps.m", "tsfn.m", "wm.m", "wm_enforce.m", "wm_observe.m"],
    "xcode_settings": {
      "CLANG_ENABLE_OBJC_ARC": "YES",
      "MACOSX_DEPLOYMENT_TARGET": "12.0"
    },
    "link_settings": {
      "libraries": ["-framework AppKit", "-framework ApplicationServices", "-framework CoreGraphics", "-framework UserNotifications"]
    }
  }]
}
