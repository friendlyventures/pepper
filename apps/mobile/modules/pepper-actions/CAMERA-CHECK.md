# Camera regression check

Use a physical iPhone and Android phone with a test chat. Keep the draft unsent. On iOS 16, choose **Camera** from the attachment menu and skip inline preview checks.

## iOS 17 and later

- With Photos permission undecided, open **+**. Check that the first prompt appears here and never at launch. Test Full, Limited and denied access separately. Limited Recents must contain only approved items. Change access with the trailing add button and check that the strip updates. After denial, the system picker and camera must still work independently.
- With enough approved items to scroll, drag left starting on the camera, then repeat from a thumbnail. The camera and photos should move together without opening capture. Scroll back to the start and confirm the live tile returns. Check that a short flick leaves a usable first tile or scrolls it fully out of view.
- Select two recent items, scroll them offscreen and back, then remove the first. Check the remaining selection number and draft order. Open the full library and cancel. Confirm there are no duplicated or lost selections.

## Android

- With the embedded picker, swipe up from the live tile, then repeat from the photo grid. The tile should recede, leaving the expanded system gallery at full width. Scroll through photos and albums. Pull down at the top or tap **Show camera** to restore the compact tray and live preview.
- Check a narrow screen and a front-only camera. Mix a library photo with a capture, expand and collapse the gallery, then press Back. Confirm the keyboard returns, the draft survives and reopening **+** starts compact. On a device without the embedded picker, check the standalone library and camera actions.
- Check that the camera is released while the gallery is expanded, in the full library, previewing a draft, fully backgrounded or after closing the tray. Use `adb shell dumpsys media.camera` to inspect active clients. Verify live preview resumes when visible.

## Capture and review

1. Start with camera permission undecided. Tap **+**. The library works without camera access. Tap **Camera**, deny access, and confirm the library still works. Allow camera access in Settings and return to the chat.
2. Reopen **+**. Move a hand in front of the lens. The first tile must show the motion without another prompt.
3. Tap the tile and wait at least three seconds after the transition. The full camera must stay open and track movement. Cancel. The tray must return with a moving preview and no new attachment.
   - With a text draft, repeat **+ → Camera → Cancel → X**. Tap the X where the plus was as soon as the tray returns, including before the first live frame. Type immediately. The keyboard must accept input on the first tap with no pause, the existing draft must survive, and the camera must release.
   - Repeat with a previously selected image, then close and reopen the tray rapidly. Check that the image is still selected once, the preview resumes, and the next tap opens one camera. On iOS, also try scrolling the tile offscreen and backgrounding during the return transition. No preview should start while hidden.
4. Reopen the camera, wait again and take a photo. Retake it, then accept it. Exactly one photo should appear in the draft.
5. Add text and repeat steps 2–4 with the first photo still attached. Cancel must preserve the draft. Accepting another photo should append it once and preserve the text and order.
6. With the tray open, background the app and return. Check motion again, then open the camera and repeat the background and return. Confirm capture still works and the existing draft survives. Discard the draft.
7. In a video-enabled chat, record a short clip. Confirm the review shows a poster, play the clip and accept it. Check that the draft gains exactly one playable video. Discard without sending.
