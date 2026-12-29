# Pepper call sounds

These seven original, synthesized effects are local playback assets. They use
mono 16 kHz signed 16-bit little-endian PCM with a 44-byte RIFF/WAVE header.
The quiet portion of each loop sets the interval between sounds. Play at the
file rate and preserve that silence. Never send these samples to the peer.

| File | Play when | Duration | Mode |
| --- | --- | ---: | --- |
| incoming.wav | A foreground invitation needs a local ringer | 2.8 s | Loop |
| connecting.wav | Dialing or establishing a call | 1.7 s | Loop |
| ringback.wav | The outgoing call is ringing | 3.6 s | Loop |
| connected.wav | The audio path first becomes active | 160 ms | Once |
| busy.wav | The other party declines | 650 ms | Once |
| reconnecting.wav | A previously active call loses its audio path | 2.4 s | Loop |
| disconnected.wav | The conversation ends | 270 ms | Once |

## Playback

Use one player per device. Change the cue only on a state transition. Stop the
previous cue before starting another and ignore stale callbacks from earlier
calls. Stop on answer, dismissal, expiry or loss of playback ownership. Never
extend the original ring deadline. Skip the disconnect sound after a decline
signal, a missed incoming call or an answer on another device.

Keep the in-app ringer silent when the system already handles the call,
including when it silences the alert. Honor quiet modes, user notification
preferences and audio interruptions. Preserve the active speech route for
progress sounds. Keep on-screen state and controls usable with sound off.

## Maintenance

Run `node packages/call-tones/render.mjs` to verify the shipped audio, or
append `--write` to regenerate it. The renderer uses no external audio or
dependencies. Review changed WAV files before updating their individual
SHA-256 entries in `ci/reviewed-binaries.json`. The script never changes that
manifest. Test loops across a boundary and stop each cue during playback.
