# Supervised iMessage group pilot for macOS Tahoe

This local adaptation runs under the existing signed Trellis executable. The persistent loopback service keeps its original server snapshot and groups disabled. Its Swift CLI still has an independent selection failure on this OS. The supervised worker uses an Objective-C Accessibility adapter and the fork's HTTP routing, authorization, and write ledger. It is an operator tool for a named English-language iMessage group in an unlocked Aqua session.

## Boundaries

- An operator must identify the exact authorized sender, group ID, thread GUID, title, complete sorted handle list, and action. Use only approved contacts. Never select a group from its title alone.
- The shell reads the selected identifier and checks the console and current roster. The native helper checks a fresh matching nonce, its own Messages instance and launch time, and the window title. It skips the transcript and conversation list. It uses process-targeted events. Some sheet and picker operations may activate that secondary instance.
- The worker consumes one private operator request and accepts one exact job through an ephemeral 127.0.0.1 HTTP server. The temporary token stays in memory. No listener remains after that job. Keep the persistent service's group flag off.
- The only Messages database connection is read-only. Inspect the saved result before another operation. On any timeout, error, or interruption check the actual destination and the persistent writes.sqlite ledger. Do not replay. Never issue a replacement key for an unresolved write.
- The emoji option is opt-in through both groups and emojiPhotos in the injected worker. It uses the native picker. It does not import files into Photos. The original file-upload route is a separate, unverified feature. No automatic topic analysis is enabled.

## Local layout

From the private installation root, compile with

```sh
umask 077
clang -fobjc-arc -Wall -framework AppKit -framework ApplicationServices -framework Carbon source/relay/tahoe/GroupUI.m -o GroupUI
PATH="$PWD/bin:/usr/bin:/bin" bin/node --test source/relay/server.test.mjs source/relay/tahoe/verify.test.mjs
```

Use a private directory outside the checkout, with this fork in source/, the authorized Node 24 runtime in bin/node, and a signed Trellis.app whose executable accepts a Node script path. The operator supplies a user Aqua agent with label com.trellis.imessage-relay.supervised, WorkingDirectory set to that private directory, ProgramArguments set to the absolute paths to Trellis.app/Contents/MacOS/Trellis and source/relay/tahoe/worker.mjs, and Umask 63 (decimal). Set StandardOutPath to the private logs/tahoe.log. Leave RunAtLoad and KeepAlive off. No bearer or group details belong in this plist. Invoke bin/node source/relay/tahoe/monitor.mjs with the planned action after loading the agent. The system must already allow the signed process to use Accessibility and the Messages folder.

The local supervised.plist is outside LaunchAgents, with KeepAlive and RunAtLoad off. This pilot uses a local qa-worker.mjs entry point which imports worker.mjs. When an approved session begins, bootstrap this one-shot job in the user GUI domain. Unload it at the end. The operator runs ./qa-run.zsh with the exact action, which must match the private plan. The shell checks the user and lock state and starts the monitor. Inspect logs/tahoe.log for the new result. A process exit alone cannot verify a write.

Create supervision.private in the installation root with mode 0600, never in source. It is a JSON object with action, a unique stable requestId for this operation, expires in epoch milliseconds between 65 seconds and 1 hour out, guid, groupID, title, sender and handles. Remove this private plan after the session.

| Action | Additional plan fields and limits |
| --- | --- |
| preview-leave | Open the Leave prompt, select only Cancel and verify dismissal and continued membership. |
| inspect | Open the exact group and details without submitting an edit. |
| preview | emoji, lowercase English query and color. Select and cancel, verifying that the photo identifier did not change. |
| photo | Same fields as preview plus beforePhoto, the existing groupPhotoGuid or an empty string when absent. The worker posts confirm, emoji and color. An exact emoji and selected matching swatch must be present before Done. |
| messages | draft must already be the exact approved plain text in the isolated composer. after is the pre-test message row baseline. Reconcile any existing or uncertain send first. |
| rename | newName with US-layout letters, spaces and ampersands. Each typed prefix is checked. |
| remove | member in +1 format, menuIndex as a zero-based candidate. The actual menu must independently expose that number. At least three other participants are required. |
| add | member in +1 format. The matching iMessage suggestion and selected recipient token are both checked. |
| leave | Requires explicit departure approval, authorizeDeparture true, and at least three other participants. The live departure is unverified. Another person would have to restore membership. |

An approved preview used the test tube emoji and a green swatch. UI labels and available colors vary by OS and language. Only that combination was tested on this Mac. A preview does not send a message. A successful group icon update changes the shared image for everyone.
