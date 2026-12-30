# Call wakeups

This is an opt-in transport for a trusted one-to-one voice invitation. It carries no
media, SDP, peer address, caller identity, name or message. Home checks contact
permissions and the original deadline before dispatch. Clients authenticate to
home for call state and enforce the same deadline locally, including when offline.

## Restricted rollout

The default Worker build returns 404 for call routes even if prior secrets
remain. The separate `ringing` mode requires the private `PEPPER_CALL_RINGS`
and `PEPPER_CALL_APP_ATTEST` bindings both set to `1` and a verified
`PEPPER_CALL_APP_ID_PREFIX`. Missing configuration disables call traffic on both
platforms. Normal message notifications use their existing bindings.
Only enable this on a separately approved deployment after checking the app's
entitlements, CallKit handling and the production APNs topic. Keep call
revocation available during a rollback so devices can finish opting out.

Use the registered ten-character App ID prefix. Verify it with Apple.
Check APNs production authorization for `com.friendlyventures.pepper.voip`
independently of ordinary notification delivery. A topic failure must stay
confined to calls. Never resend the invite as a standard message.
The expected bundle is fixed at `com.friendlyventures.pepper`. Configure no
manual pins. A missing prefix or failed proof blocks enrollment even if
a supervised pin is present. Changing the prefix or switching modes invalidates
existing grants. Android uses the confirmed installation in either mode.

[Apple's production environment](https://developer.apple.com/documentation/devicecheck/preparing-to-use-the-app-attest-service)
includes TestFlight. The verifier checks the App Attest certificate chain against
[Apple's root](https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem),
the one-time nonce, the app identity, the initial counter, production AAGUID
and the public key against the key ID and COSE key. On newer systems the
[signed distribution fields](https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server)
must indicate TestFlight or App Store with a numeric bundle version. Older
production attestations without extensions are accepted. They cannot identify
a specific distribution channel. This checks app integrity for the enrollment
operation only. It does not independently prove APNs assigned a specific token.
The native app must attest only its own current tokens on explicit opt-in.

Only the synthetic test harness exercises `PEPPER_CALL_VOIP_PAIRS`. Neither
build declares it. Keep tokens, proofs, pins and credentials out of logs,
tickets and source. A silent challenge alone proves ordinary delivery only.

## Local verification

After installing the workspace lockfile, run these commands in `apps/push`.
The tests use a local Worker runtime with mocked providers and generated keys.
The builds write only local artifacts. Inspect each generated Worker configuration
before the next build replaces it.

```sh
npm test
npm run build
node -p "require('./.cloudflare/output/v1/workers/default/worker.config.json').env.PEPPER_CALL_BUILD"
npm run build -- --mode ringing
node -p "require('./.cloudflare/output/v1/workers/default/worker.config.json').env.PEPPER_CALL_BUILD"
```

Expect `off` then `production`. Only the second configuration should declare
the three private call bindings. Deployment and secret provisioning are separate.

## Device management

POST JSON to `https://push.peppermessenger.com/v1/` with the confirmed message
installation's management bearer. Use its existing 64-digit lowercase hex
`route`. Never expose management credentials or provider tokens to home.

1. On iOS, listen for the silent ordinary APNs `callChallenge` first. POST
   `call-bind` with `{route}` (204). The nonce is 64 lowercase hex digits,
   single use and valid for 60 seconds. No challenge uses PushKit. If the
   background notification doesn't arrive, leave enrollment incomplete.
2. With current consent POST `call-enroll` on iOS with `{route,voip,proof}`.
   Use the current lowercase hex PushKit token and lowercase hex SHA-256 of
   UTF-8 `pepper/call-bind/1:<route>:<nonce>:<voip>`. In production include
   `keyId` and `attestation` in that same JSON object. Both use standard padded
   Base64 for the 32-byte key ID and up to 12 KiB of CBOR respectively. The
   request limit is 18 KiB. Generate a new key at opt-in and attest it with the
   raw SHA-256 digest of UTF-8
   `pepper/call-attest/1:<route>:<nonce>:<voip>:<proof>`. Use no angle brackets
   or trailing newline. Each challenge is consumed before verification. Leave
   calls in foreground-only mode if attestation fails. Use management bearer
   renewal to avoid generating a key for each refresh. Android sends only
   `{route}` and reuses the confirmed [FCM installation](https://firebase.google.com/docs/cloud-messaging/migrate/tokens-to-fids).
   A successful response returns `{callRoute,trigger,expires}`. Both credentials
   are fresh 64-digit lowercase hex strings. Pass only this grant and `route`
   to the authenticated home. The lease ends at the earlier of 30 days or the
   ordinary installation's expiry. Times are Unix milliseconds.
3. Renew the ordinary lease first. POST `call-renew` with `{route,callRoute}`
   for an updated `{expires}`. Re-enrollment rotates the entire call grant.
4. Serialize changes. On opt-out, logout or token change, cancel pending proof
   work, disable at home and POST `call-revoke` with `{route,callRoute}` (204).
   If enrollment is unresolved, POST `call-unbind` with `{route}` (204) to
   terminate all grants and challenges on this installation. Ignore stale
   callbacks. Confirm replacement tokens again. Ordinary replacement, expiry
   and revocation also remove call authority.

## Home dispatch

POST `call-send` with the **call trigger** bearer and exactly
`{route,callRoute,action,event,expires}`. Use a fresh random lowercase canonical
UUIDv4 per device. Both `ring` and `stop` use the same event and original
30-second ring deadline. A 204 includes expired and duplicate no-ops and does
not confirm ringing. Handle 400 as invalid input, 410 as lost call authority,
429 as limited and 503 as transient. Never extend expiry to retry.
If a home clock is up to five seconds ahead, a ring gets 503 until its
remaining lifetime is at most 30 seconds. A stop still takes effect immediately.
Device call grants end at least five seconds short of the 30-day maximum
when issued, and no later than their parent message registration.

* iOS rings use production `api.push.apple.com`, topic
  `com.friendlyventures.pepper.voip`, type `voip`, priority 10 and expiration 0.
  [Apple requires cancellation over the call connection](https://developer.apple.com/documentation/pushkit/responding-to-voip-notifications-from-pushkit).
  A stop records a tombstone only. The phone must reconcile immediately with home.
  There is no alert fallback, even for BadTopic or TopicDisallowed.
* Android uses high-priority data for rings and normal data for stops after a
  ring was handed to FCM. TTL rounds remaining seconds down. Delivery is
  unordered so retain stopped events on device, too.
* Data is `{kind:"call",action,event,expires}` with string values. APNs adds
  `aps.content-available=1`. No badge, collapse ID or user-supplied copy.

Per installation, at most three challenges and six enrollments per 15 minutes.
Ring and stop each allow 12 provider attempts per minute and three attempts per
event. Up to 32 event records remain through expiry plus 60 seconds. Edge IP
budgets apply separately. Test with `npm test -w pepper-push` using synthetic
installations and mocked providers. No live delivery is exercised.
