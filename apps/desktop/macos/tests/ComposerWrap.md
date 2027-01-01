# Mac composer wrap regression

Use a disposable chat with the attachment button visible and no active reply.
Set the window frame to 375 × 512 points including the title bar and excluding the shadow.
At the default 14-point system font, the 267-point composer has 243 points for text.

1. Type `We should bring lemons for the picni`. The composer should be one line high (36 points).
2. Type `c`. The word `picnic` should move to the next line, and both lines should be fully visible immediately (54 points). Delete the last character to shrink back. Pasting the complete sentence into an empty field should also show two lines.
3. Select `bring`. Widen the window to 376 points and back several times. Expect one line at 376 and two at 375, with the selection and transcript position intact. If system font metrics differ, repeat across adjacent widths at the first wrap.
4. Reopen the conversation with the draft from step 1 restored. Press Left, then Right, then type the final `c`. The first keystroke must grow the field. Reopen with the full draft, move the caret the same way, and press Backspace. It should shrink immediately.
5. Move the caret to the end. Use Shift-Return to add lines past the height cap. The caret should remain in view as the editor scrolls. Clear the test draft without sending.
