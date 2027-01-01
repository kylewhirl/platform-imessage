# Trellis group watcher

This is a separate Aqua LaunchAgent for the macOS Tahoe pilot. It watches only explicitly enrolled local iMessage groups. The persistent HTTP relay does not gain group privileges or an additional listener. Automatic actions are limited to sending a reply, sharing a locally generated Trellis card, naming the enrolled chat, and selecting an emoji and background. The automatic UI action allowlist excludes member changes and departure.

## What activates it

The pilot configuration uses firstMention and addressed mode. After enrollment another participant must include “Trellis” in a new text. An example is “Trellis, what should we pack for a camping trip?” The first eligible mention starts automatic topic styling. Messages sent by the Mac's own account, reactions, edits, attachment-only events, service notices and historical messages are excluded. A six-second quiet period combines bursts. Only the most recent eligible message in a burst is considered for an answer. The Mac uses its existing iMessage identity.

- The local Foundation Models helper sees up to five recent eligible texts from this group. It can return a proposed title, a topic key, and a short answer. All UI actions and destinations come from the local policy. The model receives no tools. Keyword matching and short fallback answers work if the helper is unavailable.
- A recognized topic selects from a fixed emoji and color palette. Automatic restyling is limited to changed topics at least six hours apart. “Trellis name this group” requests a fresh choice from context. Clear new topics can replace an existing name and image.
- With addressed mode, Trellis replies to mentions and limits responses to one per 30 seconds. Optional commands mode requires a leading “Trellis” for a reply and an explicit styling request for edits. Topics mode also answers new topics.
- “Trellis stop” pauses the group. The local stop command pauses all enrolled groups. Starting again skips history and clears per-group pauses. A roster, identity or account mismatch stops action. Recheck membership before re-enrolling.
- “Trellis share your contact” is limited to a configured phone number or email. No account number is inferred. The optional vCard path temporarily uses the general pasteboard, preserves its previous content in memory and restores it if unchanged. It refuses marked sensitive or oversized pasteboards. Until a card is configured, the assistant can explain that it is unavailable.

## Installation for the existing local pilot

Use the private installation layout in ../tahoe/README.md with the repository in source/. The Mac needs Node 24, the macOS 26 SDK, and the same signed Trellis executable with Messages folder access and Accessibility. A working unlocked foreground user session is required. Messages UI automation can briefly display or activate a secondary Messages window. It cannot operate as a headless server behind a login screen. Nothing here changes the lock, the active user, or privacy settings.

From the private installation root, build the two local helpers. The optional Swift helper needs the FoundationModels SDK and a supported device. On the pilot machine the Swift build also uses its existing installation-local compiler overlay.

```sh
umask 077
mkdir -p auto logs
clang -fobjc-arc -Wall -Werror -framework AppKit -framework ApplicationServices -framework Carbon source/relay/tahoe/GroupUI.m -o AutoUI
swiftc -parse-as-library -target arm64-apple-macosx26.0 source/relay/auto/TrellisLocal.swift -o TrellisLocal
cp source/relay/auto/groups.zsh groups.zsh
chmod 700 groups.zsh
touch auto/STOP
```

Keep auto/groups.json in the private installation root with file mode 0600. Set enabled true, firstMention true and mode addressed. The groups array must contain one entry for each approved destination. Each has the exact chat guid, groupID, local sender, sorted remote handles, and start equal to the latest enrolled message row ID. The watcher rechecks those fields against the read-only database. Never place identities, chat contents, or private configuration in the checkout.

Use a user Aqua LaunchAgent labeled com.trellis.imessage-relay.groups with the installation root as WorkingDirectory and only two ProgramArguments, the absolute paths to Trellis.app/Contents/MacOS/Trellis and source/relay/auto/watch.mjs. Set RunAtLoad and KeepAlive true, ThrottleInterval 30, Umask 63 decimal, and StandardOutPath to the private logs/groups.log. No bearer or conversation data belongs in the plist. Bootstrap in the GUI domain.

```sh
./groups.zsh status
./groups.zsh start
./groups.zsh stop
./groups.zsh contact
```

The contact command prompts locally and pauses processing. Start to apply after checking the destination. Status reports counts without chat text or addresses. The events database stores hashed group and action keys, cursor positions, topic keys and timing. No raw message history is stored by the watcher. A paused session skips stale events older than ten minutes. A consumed action is never replayed after an uncertain result. Check Messages before sending anything manually.

## Verification limits

An action must match the enrolled group, current member list, live console, isolated process and the incoming text in the selected conversation. No database writes go to Messages. The worker checks subsequent local message or metadata changes. A local send is not a delivery receipt. UI labels, offscreen message cells, drafts, input layouts and concurrent activity can prevent an action. Native file upload, arbitrary group enrollment, and a separate bot phone account are not provided by this agent.

Run the synthetic tests from the checkout with Node 24.

```sh
node --test relay/auto/auto.test.mjs relay/tahoe/verify.test.mjs relay/server.test.mjs
```
