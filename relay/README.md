# Trellis local iMessage relay

This fork adds an optional Node 24 HTTP service and a Swift CLI protocol. It requires a logged-in Mac with Messages configured. The token grants access to **every conversation** in that macOS user's Messages account. Use a dedicated macOS user and Apple Account. Keep SIP enabled.

## Start on the Mac

From the repository root, with Xcode and Swift 6.1 or newer installed, run the following in the dedicated user's Terminal.

```sh
swift build -c release --product imessage-cli
.build/release/imessage-cli authorize all
node --test relay/server.test.mjs
export RELAY_TOKEN="$(openssl rand -hex 32)"
node relay/server.mjs
```

Use the fork's binary. The upstream Homebrew CLI lacks --relay-input. Grant only the permissions needed in the dedicated profile. Keep the Mac awake and the user logged in. The token above changes on restart. For unattended use, inject a persistent random token from a secret manager into the service and client. Do not commit it.

The server listens on 127.0.0.1:8787. Run a trusted client on the Mac or use an authenticated private tunnel. There is no public listener, Supabase connector or hosted service. Never expose the plain HTTP port directly. From a shell with the same token, try a read first.

```sh
curl -fsS -H "Authorization: Bearer $RELAY_TOKEN" http://127.0.0.1:8787/v1/me
```

## Contract

Every request requires the bearer token. POST requires application/json and an Idempotency-Key of 8–128 letters, digits, underscores or hyphens. Use a new UUID per logical write. Reuse the same key and exact body on a transport retry. Encode the entire chat ID from the API with encodeURIComponent (including #). GET pages accept either ?before= or ?after= with the upstream cursor.

| Method and path | Input or response |
| --- | --- |
| GET /v1/me | Current identity |
| GET /v1/chats | Inbox |
| GET /v1/chats/:id | Conversation with participants |
| GET /v1/chats/:id/messages | Message history |
| GET /v1/events | SSE of upstream event batches, live only. Reconcile history on reconnect. |
| POST /v1/chats | {"recipients":["+14155550123","+14155550124"],"text":"Hello"} creates or resolves a conversation and sends immediately |
| POST /v1/chats/:id/messages | {"text":"Hello"} |
| POST /v1/chats/:id/attachments | {"extension":"pdf","base64":"..."} supports jpg, png, pdf, mp4, m4a, txt. Max 6 MiB decoded. |

JSON responses wrap the upstream value in result. A successful call does not guarantee delivery. The SQLite journal in ~/.trellis-imessage.sqlite stores keys, request hashes, timestamps and status only. Completed keys expire after 24 hours. Duplicate completed writes return duplicate=true without the original response. A 409 can mean a conflicting request or a pending/uncertain outcome. On 502 or an interrupted write, inspect Messages before doing anything else. An uncertain key stays blocked across restarts. At most 16 operations queue in memory. Unstarted writes lost on shutdown may need manual reconciliation. An SSE disconnect has no replay buffer.

## Experimental group actions

Disabled over HTTP unless started with RELAY_GROUPS=1. Only test in a disposable English-language iMessage group with consenting participants. All actions are real changes visible to group members. Include {"confirm":"<exact decoded chat ID>"} in each POST body plus the fields below.

| Suffix of /v1/chats/:id/ | Additional fields |
| --- | --- |
| rename | name |
| add | member (E.164 or email) |
| remove | member (exact handle must appear in the accessibility tree) |
| photo | extension (png or jpg), base64 |
| leave | none |

These routes use Messages accessibility controls and check the local thread after the action. They do not write to chat.db. They are unverified on macOS. English labels come from the upstream ChatKit localization tables and some controls are inferred. A different panel hierarchy, localized name, contact alias, disabled control, OS dialog or delayed sync can stop an action. A photo check detects a changed photo identifier only. A failed action may leave a dialog open or a change pending. Inspect the Mac before continuing.

## Mac acceptance checks

1. Build the CLI and confirm /me identifies the test account. Check /chats and /messages pagination. Verify a bad token returns 401.
2. Subscribe to /events and use a test group to check inbound, outbound, duplicate-key handling and file delivery on another device.
3. Create a test group with three other iMessage users. Try rename and photo, then add and remove a consenting test user. Verify on another device after each action. Leave last. Confirm read-only and mixed-service chats reject edits.
4. Repeat after Fast User Switching to a different profile and after locking the screen. Recheck after each macOS update. Do not assume that Accessibility is functional in an inactive session.

### Supervised macOS Tahoe adapter

See [the operator guide](tahoe/README.md) for the separate one-shot worker. It uses a second Messages instance and verifies the thread, roster and result. It supports a native emoji with a background color in the photo request when the worker explicitly enables emojiPhotos. The ordinary service keeps this path disabled. The original file upload path remains unverified. Use preview or preview-leave for checks without submitting a change.

### Optional automatic group watcher

The [local group watcher](auto/README.md) handles future incoming texts for explicitly enrolled groups, uses on-device topic selection, and can reply when addressed. It runs as a separate user agent. The Mac needs an unlocked Aqua session for Messages UI actions.
