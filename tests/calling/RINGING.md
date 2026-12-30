# Incoming voice call reliability review

A paired desktop could show an invitation while the same account’s foreground phone stayed silent. The checks below reproduce ways that can happen. There was no device trace for the reported calls, so they cannot identify which failure occurred on those calls.

## Lessons from Telegram and Signal

- [Telegram’s multi-device flow](https://core.telegram.org/api/end-to-end/video-calls) sends the invitation to active devices. [Telegram Desktop waits for a receipt](https://github.com/telegramdesktop/tdesktop/blob/ee5819bf3913f9e61cb4135c07bb37f58798711e/Telegram/SourceFiles/calls/calls_call.cpp#L904-L917) before playing ringback. Pepper keeps delivery independent per device. Updated callers show **Calling…** until one eligible device confirms presentation.
- [Signal iOS distinguishes early presentation from readiness to answer](https://github.com/signalapp/Signal-iOS/blob/8bbac7867195482f5f91d51aa5f2d93d323adeda/Signal/Calls/IndividualCallService.swift#L1159-L1173). Pepper coalesces foreground and push reports for one event under the same CallKit UUID. The node must authenticate the current invitation before an early answer can proceed.
- [Signal RingRTC selects the accepting device and retires the others](https://github.com/signalapp/ringrtc/blob/60446f058984e3ae954f8b93914995e907ced2d4/src/rust/src/core/call_fsm.rs#L364-L388). Pepper’s home already chooses the first valid answer. A presentation receipt gives no claim on that decision and cannot renew a lease. The caller sees no device identifiers or counts.

## Failures and safeguards

| Failure exercised | Required behavior |
| --- | --- |
| A delayed foreground snapshot arrives after a cancel or redial | Check the latest revision before presenting. Resume and network hints refresh the current paired session independently of an older mailbox read. |
| The phone bridge throws, refuses or reports idle after a handoff | Reconcile with a fresh owner snapshot and bound attempts by event and original expiry. A registered phone needs explicit native release before the app can take over. Respect OS filtering. |
| Prior call cleanup overlaps the next invitation | Release retired handles, coalesce duplicate callbacks, and give the previous cancellation a bounded head start across homes. Do not evict an answered call. |
| A phone push races a foreground sibling or a small clock difference | Keep the same event and deadline through retries. Stop when another device answers. A positive clock difference up to five seconds never adds time to the local 30-second ring window. |
| An acknowledgement reply stalls or arrives after Answer | Use an independent exchange for the exact presentation hint. The Windows helper dispatches it separately and ignores the stale response when tracking the accepted call. |

## Android notification check

Run this check on a disposable Android 15 emulator. Use test credentials, a simulated scoped resolver and no microphone input. Send the same explicit package-local ring and stop broadcasts as the Firebase service. Keep Android’s real notification manager, Telecom, encrypted ticket store and receiver. A mocked notification manager cannot catch this failure.

1. Grant the fixture its notification and microphone permissions and register an incoming-call channel. Stop its process, turn the screen off and deliver a fresh voice invitation. After authenticated resolution, require a matching notification in the shade with Answer and Decline. Check that the notification exists before accepting a presentation receipt.
2. Open the app. Confirm the same invitation has one native owner. Answer from the app, then replay a stale button during a new call. Only the first decision should reach its original worker. Confirm that a sibling answering removes the alert and the in-app controls.
3. Withhold resolution for a fresh event and keep the authenticated foreground connected. After one full scoped exchange and retry allowance, require a persisted cancellation marker and another owner read before the app can ring. Replay the push and check that it cannot open a second session. A prior notification, a decision, Do Not Disturb or a restored ticket must prevent this handoff.

On API 35 the system rejected a standalone incoming `CallStyle` in `NotificationManager.notify`. At that point Pepper has no foreground service, user-initiated job or full-screen intent. Pepper uses a regular call-category notification on its incoming channel until the person answers. The answered service can use `CallStyle` for the ongoing call. Delivery to the shade does not establish that the screen woke or sound played.

## Regression evidence

- [Controller handoff tests](../../apps/mobile/test/ringReliability.test.mjs) and [ringback tests](../../apps/mobile/test/callRingback.test.mjs) cover stale replies, retries, expiry, mixed versions, fallback and sibling decisions. In a separate two-process simulation with delayed replies, 400 redials produced one new presentation per device and no stale alerts. These were scripted sequences.
- [Paired home tests](../../apps/node/src/call_ring_tests.rs) hold the fake gateway at HTTP 503 for five seconds, then allow the original event through. They also exercise the losing device, credential rotation and revocation. Cross-home checks negotiate versions 1, 2 and 3. Only version 3 carries the aggregate confirmation.
- [Native worker tests](../../apps/mobile/modules/pepper-iroh/rust/src/voice/ring/tests.rs) exercise early Answer during an outstanding request. The [foreground transport test](../../apps/mobile/modules/pepper-iroh/rust/src/lib.rs) holds a receipt open indefinitely while Answer acquires its client. The [Windows voice tests](../../apps/desktop/windows/tests/voice.test.cjs) return a stale receipt after acceptance and verify that the accepted home still authorizes the connection.
- [Sleeping-device acceptance](README.md#incoming-calls-on-a-sleeping-device) uses real loopback signaling, native media and synthetic presentation. It verifies that resolving alone leaves the caller waiting, presentation advances ringback before Answer, and missed stops or duplicate pushes cannot extend the deadline.

**Limits.** A device can confirm presentation even when its sound is muted. An old node, an older receiving client or a lost receipt can leave an updated caller on **Calling…** until Answer. A prolonged outage can still defeat a bounded retry. These checks did not exercise production push networks, physical lock screens, user Focus settings or live conversations. See the [node contract](../../apps/node/README.md) and [push contract](../../apps/push/CALLS.md) for integration details.
