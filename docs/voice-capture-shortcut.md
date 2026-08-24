# Voice capture — iOS Shortcut setup

Tap → talk → done. Audio goes to neutron, local Whisper (large-v3-turbo) transcribes it
— dramatically better than iOS dictation, and genuinely fine with whispered/quiet speech
— and the text routes exactly like typing into the overlay bar. The response carries the
transcript, so you see what it heard.

## The Shortcut

Shortcuts → + → name it **Capture** (icon: 🎙). Actions:

1. **Record Audio** — Quality: High, Start Recording: Immediately, Finish: On Tap.
   (One tap to stop; that's the whole interaction.)
2. **Get Contents of URL**
   - URL: `http://neutron:9310/capture/voice`
   - Method: POST
   - Request Body: **File** → *Recorded Audio*
3. **Get Dictionary Value** — key `text` from *Contents of URL*.
4. **If** *Dictionary Value* *has any value* → **Show Notification**: title `Captured`,
   body *Dictionary Value* → **Otherwise** → **Show Notification**: `Didn't catch that`
   → **End If**.

## Making it one tap from anywhere

Pick whichever you'll actually touch (all launch the same Shortcut):

- **Action Button** (iPhone 15 Pro+): Settings → Action Button → Shortcut → Capture.
  Press-and-go, even from lock. The best option if you have the button.
- **Back Tap**: Settings → Accessibility → Touch → Back Tap → Double Tap → Capture.
  Works on every iPhone, no looking required.
- **Lock Screen widget**: customize Lock Screen → add the Shortcuts widget → Capture.
- **Control Center** (iOS 18): add a Shortcuts control → Capture.

## Notes

- Needs Tailscale up on the phone. If the POST fails, the recording is lost — for a
  fallback, add an "If failed → Save File (Recorded Audio) to iCloud/Captures" branch
  and replay them later by POSTing the saved files.
- The transcript lands in the daily note (or wherever the router files it) like any bar
  capture; run results surface on the overlay as usual.
- Whispering works. Speak close to the mic; Whisper handles low volume far better than
  dictation does. If quality ever dips, the daemon (`ops/transcriber.py` on neutron,
  `note-transcriber.service`) can swap models by changing one constant.
