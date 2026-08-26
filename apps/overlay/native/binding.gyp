{
  "targets": [{
    "target_name": "cursor",
    "sources": ["cursor.c"],
    "xcode_settings": {
      "OTHER_CFLAGS": ["-fblocks"]
    },
    "link_settings": {
      "libraries": ["-framework CoreGraphics", "-framework CoreFoundation", "-framework AppKit", "-framework ApplicationServices"]
    }
  }]
}
