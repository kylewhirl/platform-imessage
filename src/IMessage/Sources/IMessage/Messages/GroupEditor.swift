import AppKit
import ApplicationServices
import IMessageCore
import PlatformSDK

extension PlatformAPI {
    public func changeGroup(_ id: String, action: String, value: String) async throws {
        guard ["rename", "add", "remove", "leave", "photo"].contains(action),
              action == "leave" || !value.isEmpty,
              let before = try await getThread(threadID: id), before.type == .group,
              !before.isReadOnly, (before.extra as? [String: Any])?["isSMS"] as? Bool != true
        else { throw ErrorMessage("Expected a writable iMessage group") }
        let guid = try await runDBQuery { db, _, _ in try Self.originalThreadID(db: db, id) }
        func contains(_ chat: PlatformSDK.Thread) -> Bool {
            chat.participants.items.contains {
                [$0.user.email, $0.user.phoneNumber].compactMap { $0?.lowercased() }.contains(value.lowercased())
            }
        }
        if action == "remove" || action == "leave" {
            guard before.participants.items.count >= 4 else { throw ErrorMessage("Requires four members") }
        }
        if action == "remove" && !contains(before) { throw ErrorMessage("Unknown member") }
        if action == "add" && contains(before) { throw ErrorMessage("Already a member") }
        if action == "rename" && before.title == value { return }
        try await withMessagesController { try await $0.editGroup(guid, action: action, value: value) }
        // Observe the database, never mutate it. Never repeat a UI action on timeout.
        for _ in 0..<30 {
            try await Task.sleep(nanoseconds: 300_000_000)
            guard let now = try await getThread(threadID: id) else { continue }
            switch action {
            case "rename" where now.title == value: return
            case "add" where contains(now): return
            case "remove" where !contains(now) && now.participants.items.count == before.participants.items.count - 1: return
            case "leave" where now.isReadOnly: return
            case "photo" where now.imgURL != nil && now.imgURL != before.imgURL: return
            default: continue
            }
        }
        throw ErrorMessage("Group change unconfirmed. Inspect Messages before retrying.")
    }
}

// Experimental English UI. Only address elements in the selected Messages process.
// Avoid global keystrokes, screen coordinates and clipboard access.
struct GroupEditor {
    typealias Node = AXUIElement
    let pid: pid_t
    let selected: () -> Bool

    private func attr(_ node: Node, _ key: String) -> CFTypeRef? {
        var result: CFTypeRef?
        guard AXUIElementCopyAttributeValue(node, key as CFString, &result) == .success else { return nil }
        return result
    }

    private func role(_ node: Node) -> String { attr(node, "AXRole") as? String ?? "" }

    private func labels(_ node: Node) -> [String] {
        ["AXTitle", "AXDescription", "AXValue", "AXPlaceholderValue"].compactMap {
            (attr(node, $0) as? String)?.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    private func tree(_ root: Node) throws -> [Node] {
        var nodes = [root], i = 0
        while i < nodes.count {
            guard nodes.count < 2500 else { throw ErrorMessage("Unexpected Messages layout") }
            let node = nodes[i]
            i += 1
            if ["AXOutline", "AXWebArea"].contains(role(node)) { continue }
            nodes += attr(node, "AXChildren") as? [Node] ?? []
        }
        return nodes
    }

    private func find(_ roles: [String], _ names: [String], in root: Node? = nil) async throws -> Node {
        for _ in 0..<12 {
            guard selected() else { throw ErrorMessage("Selection changed") }
            let windows = attr(AXUIElementCreateApplication(pid), "AXWindows") as? [Node] ?? []
            let roots = root.map { [$0] } ?? windows
            let matches = try roots.flatMap { try tree($0) }.filter {
                roles.contains(role($0)) && (names.isEmpty || !Set(labels($0)).isDisjoint(with: names))
            }
            if matches.count == 1 { return matches[0] }
            if matches.count > 1 { throw ErrorMessage("Ambiguous Messages control") }
            try await Task.sleep(nanoseconds: 180_000_000)
        }
        throw ErrorMessage("Missing Messages control: " + roles.joined(separator: "/"))
    }

    private func perform(_ node: Node, _ action: String = "AXPress") throws {
        guard selected(), AXUIElementPerformAction(node, action as CFString) == .success else {
            throw ErrorMessage("Messages refused action")
        }
    }

    private func press(_ names: [String], in root: Node? = nil) async throws {
        try perform(try await find(["AXButton", "AXMenuItem", "AXLink"], names, in: root))
    }

    private func fill(_ field: Node, _ value: String) throws {
        guard selected(), AXUIElementSetAttributeValue(field, "AXValue" as CFString, value as CFString) == .success,
              attr(field, "AXValue") as? String == value else { throw ErrorMessage("Field did not accept value") }
    }

    func apply(_ action: String, _ value: String) async throws {
        try await press(["details", "info", "conversation details", "show details", "conversation info"])
        let panel = try await find(["AXPopover", "AXSheet"], [])
        switch action {
        case "leave":
            try await press(["leave this conversation"], in: panel)
            let confirmation = try await find(["AXSheet", "AXDialog"], [])
            try await press(["leave", "leave this conversation"], in: confirmation)
        case "remove":
            let row = try await find(["AXRow", "AXCell", "AXButton", "AXStaticText"], [value.lowercased()], in: panel)
            try perform(row, "AXShowMenu")
            try await press(["remove from conversation"])
            let confirmation = try await find(["AXSheet", "AXDialog"], [])
            try await press(["remove"], in: confirmation)
        case "add":
            try await press(["add member", "add contact"], in: panel)
            let field = try await find(["AXTextField", "AXComboBox"], ["to", "to:", "add contact", "add member", "name, email, or phone number"])
            try fill(field, value)
            try perform(field, "AXConfirm")
            try await press(["add"])
        case "rename", "photo":
            try await press(["change group name and photo", "change name and photo", "edit"], in: panel)
            if action == "rename" {
                try fill(try await find(["AXTextField"], ["group name", "enter a group name", "name"]), value)
            } else {
                try await press(["choose photo", "choose file", "choose a photo", "choose…"])
                let sheet = try await find(["AXSheet"], [])
                _ = try await find(["AXButton"], ["open", "choose"], in: sheet)
                guard selected() else { throw ErrorMessage("Selection changed") }
                try KeyPresser(pid: pid).commandShiftG()
                let path = try await find(["AXTextField", "AXComboBox"], ["go to the folder:", "go to folder", "go to folder:"])
                try fill(path, value)
                try perform(path, "AXConfirm")
                _ = try await find(["AXStaticText", "AXTextField"], [URL(fileURLWithPath: value).lastPathComponent.lowercased()], in: sheet)
                try await press(["open", "choose"], in: sheet)
            }
            try await press(["done"])
        default: throw ErrorMessage("Unsupported group action")
        }
    }
}
