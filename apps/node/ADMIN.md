# Node access

The owner can give a member admin access in [Manage node → People](README.md#manage-the-node). Keep this listener on a trusted network. Require HTTPS outside loopback. Protect the host shell and backups separately. Run `pepper-node people --data /data` on the host to list local account IDs and roles.

## Upgrade and recovery

Existing accounts keep their identities. There is one owner and no delegated admins until the owner grants access. The upgrade ends older web sessions. Sign in again on the private console. Paired messaging sessions continue to work.

Access follows the account across paired devices. Older apps keep their existing update controls. An admin with an older app can use the private console for updates. Upgrade the app to see admin controls in Settings. Removing access ends web sessions immediately. Signing back in as an admin requires a new grant and a fresh code.

Use the [host console recovery command](README.md#open-the-private-console) to sign out all browsers. After restoring a backup, run it before allowing console access and check the saved grants. Backups can restore previously removed permissions.

Before downgrading, restrict the setup listener to the owner and sign out all browsers with the recovery command. Older versions can expose the reusable registration QR on the setup page. They also leave admin grants on disk but cannot revoke them. Remove unwanted grants before downgrading and review them when you upgrade again.

## Access log

The owner can inspect the latest 200 grant, removal and update requests. Entries identify the requesting account, time and, for role changes, the affected account. An installation request records an authorized attempt. Check **Updates** to confirm that the node is running the new version. The host recovery session acts as the owner.

## Interface for paired apps and the private console

- Device sync includes `nodeRole` as `owner`, `admin` or `member`. Legacy nodes omit it. Keep the existing `nodeUpdates` and `adminSignIn` fields for owners. Admins receive `adminNodeUpdates` instead of `nodeUpdates` and the same transient `adminSignIn` shape for their own request only. Treat a missing field in a fresh page as cleared. Show check and install to admins, never configure. Existing device update API unchanged.
- POST `/admin/request-code` takes `{"name":"Local account name"}` for admins or owners. Omit name for the existing owner flow. The node accepts 32 named requests per minute across all browsers. No roster or confirmation of account existence before login. Login and logout unchanged.
- POST `/admin/list` adds `role` (owner or admin), `actorId`, `version` (running node version) and `people[].role`. Admins see only `people` with id, name, role, owner, plus role, actorId, version and expiresIn. Owners keep all previous fields.
- POST `/admin/set-role` takes `{"id":"local account ID","role":"admin"}` or role `member`, returns `{"ok":true}`. Refresh list after changes. POST `/admin/access-log` takes an empty object and returns `{"entries":[{"actorId":"...","targetId":"...","at":123,"action":"grant"}]}` newest first, time in epoch milliseconds. Actions are grant, revoke, install, check and configure. Update entries have null targetId. Resolve names against the local roster. Both routes require the owner.
- POST `/admin/registration` takes an empty object and returns the existing /node setup payload with QR for owners only. After claim /node shows only sign-in. POST `/admin/updates` unchanged. Admins may request status, check or install. Other actions require owner. HTTP 401 means sign-in required, 403 means forbidden.
