{
  "targets": [{
    "target_name": "wm",
    "sources": ["wm.m"],
    "xcode_settings": {
      "CLANG_ENABLE_OBJC_ARC": "YES",
      "MACOSX_DEPLOYMENT_TARGET": "12.0"
    },
    "link_settings": {
      "libraries": ["-framework AppKit", "-framework ApplicationServices", "-framework CoreGraphics"]
    }
  }]
}
