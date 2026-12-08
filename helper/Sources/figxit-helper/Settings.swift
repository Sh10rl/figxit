import AppKit
import ApplicationServices
import ServiceManagement
import Sparkle

private struct Extra: Decodable {
    let name: String
    let title: String
    let state: String
    let bytes: Int
    let size: Int
    /// Shown before the size, like the version of carapace. The title stays a short name.
    let note: String?
    let revision: String?
    let info: String?
    let icon: String
    let tint: String
}

private struct ExtraCheck: Decodable {
    let version: String?
    let revision: String?
    let latest: String
    let updateAvailable: Bool
}

final class SettingsWindow: NSObject {
    var updater: SPUUpdater?
    var onMenuBarVisibilityChanged: ((Bool) -> Void)?
    private var window: NSWindow?
    private let extras = NSStackView()
    private var extrasCard: NSView?
    private var extraList: [Extra] = []
    private var pending: [String: String] = [:]
    private var checks: [String: ExtraCheck] = [:]
    private var upToDateNotices: [String: Panel.Notice] = [:]
    private var failures: [String: String] = [:]
    private let app = NSStackView()
    private let permissions = NSStackView()
    private var timer: Timer?
    private var access: Bool?
    private let compact = NSSwitch()
    private let look = NSStackView()
    private let theme = NSSegmentedControl(labels: PopupTheme.allCases.map(\.title), trackingMode: .selectOne, target: nil, action: nil)
    private let login = NSSwitch()
    private let updates = NSSwitch()
    private let menuBar = NSSwitch()
    private let zed = NSSwitch()
    private let experimental = NSStackView()

    func show() {
        if window == nil { build() }
        refreshExtras()
        reload()
        NSApp.activate(ignoringOtherApps: true)
        window?.center()
        window?.makeKeyAndOrderFront(nil)
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] timer in
            guard let self = self, self.window?.isVisible == true else { return timer.invalidate() }
            self.reload()
        }
    }

    func render(to outPath: String) -> Bool {
        if window == nil { build() }
        refreshExtras()
        reload()
        guard let window = window, let view = window.contentView else { return false }
        view.layoutSubtreeIfNeeded()
        window.setContentSize(view.fittingSize)
        view.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return false }
        view.cacheDisplay(in: view.bounds, to: rep)
        guard let png = rep.representation(using: .png, properties: [:]) else { return false }
        return FileManager.default.createFile(atPath: outPath, contents: png)
    }

    private func reload() {
        menuBar.state = Install.showMenuBarIcon ? .on : .off
        zed.state = Caret.wanted ? .on : .off
        compact.state = ListMetrics.compactEnabled ? .on : .off
        theme.selectedSegment = PopupTheme.allCases.firstIndex(of: PopupTheme.current) ?? 0
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        updates.state = updater?.automaticallyChecksForUpdates == true ? .on : .off
        let trusted = AXIsProcessTrusted()
        guard trusted != access else { return }
        access = trusted
        var trailing: [NSView] = [Panel.state(trusted ? "Allowed" : "Not allowed", trusted ? .ok : Install.splitSeen ? .bad : .off)]
        if !trusted {
            let allow = NSButton(title: "Allow…", target: self, action: #selector(allowAccess))
            allow.bezelStyle = .rounded
            trailing.append(allow)
        }
        Panel.fill(permissions, [
            Panel.row(
                icon: "sf:rectangle.split.2x1.fill",
                tint: "0A84FF",
                title: "Accessibility",
                tag: nil,
                detail: trusted ? "On. The popup works in split panes and editor terminals." : Access.detail,
                trailing: trailing
            ),
        ])
    }

    @objc private func allowAccess() {
        Access.request()
    }

    private func build() {
        let window = Panel.window(height: 320)
        window.title = "Figxit Settings"

        for (toggle, action) in [(compact, #selector(toggleCompact)), (login, #selector(toggleLogin)), (updates, #selector(toggleUpdates)), (menuBar, #selector(toggleMenuBar)), (zed, #selector(toggleZed))] {
            toggle.target = self
            toggle.action = action
        }

        theme.target = self
        theme.action = #selector(changeTheme)
        Panel.fill(look, [
            Panel.row(
                icon: "sf:circle.lefthalf.filled",
                tint: "636366",
                title: "Popup theme",
                tag: nil,
                detail: "System follows your Mac's light or dark mode.",
                trailing: [theme]
            ),
            Panel.row(
                icon: "sf:rectangle.compress.vertical",
                tint: "FF9F0A",
                title: "Compact popup",
                tag: nil,
                detail: "Shorter rows and smaller text, so the popup covers less of the terminal.",
                trailing: [compact]
            ),
        ])
        var rows = [
            Panel.row(
                icon: "sf:menubar.rectangle",
                tint: "5E5CE6",
                title: "Show in menu bar",
                tag: nil,
                detail: "Run figxit open to show the menu bar icon again.",
                trailing: [menuBar]
            ),
            Panel.row(
                icon: "sf:power",
                tint: "5E5CE6",
                title: "Launch at login",
                tag: nil,
                detail: "Start Figxit when you log in to this Mac.",
                trailing: [login]
            ),
        ]
        if updater != nil {
            rows.append(Panel.row(
                icon: "sf:arrow.down.circle.fill",
                tint: "34C759",
                title: "Check for updates automatically",
                tag: nil,
                detail: "Figxit asks before it installs an update.",
                trailing: [updates]
            ))
        }
        Panel.fill(app, rows)

        Panel.fill(experimental, [
            Panel.row(
                icon: "sf:text.cursor",
                tint: "FF9F0A",
                title: "Zed and Herdr terminals",
                tag: nil,
                detail: "Finds the cursor in Zed and Herdr.app with a hidden input method. Reopen the app after.",
                trailing: [zed]
            ),
        ])

        let extrasCard = Panel.card("Extra completions", extras)
        self.extrasCard = extrasCard
        let stack = NSStackView(views: [Panel.card("Appearance", look), extrasCard, Panel.card("Permissions", permissions), Panel.card("Experimental", experimental), Panel.card("App", app)])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 16
        stack.edgeInsets = NSEdgeInsets(top: 20, left: 24, bottom: 20, right: 24)
        stack.translatesAutoresizingMaskIntoConstraints = false
        let content = NSView()
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            stack.topAnchor.constraint(equalTo: content.topAnchor),
            stack.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            content.widthAnchor.constraint(equalToConstant: Panel.width),
        ])
        window.contentView = content
        self.window = window
    }

    private static func megabytes(_ bytes: Int) -> String {
        String(format: "%.1f MB", Double(bytes) / 1e6)
    }

    static func runEngine(_ arguments: [String]) -> (ok: Bool, output: Data, error: String) {
        guard let cli = Install.cliURL, FileManager.default.isExecutableFile(atPath: cli.path) else {
            return (false, Data(), "Figxit's engine was not found")
        }
        let process = Process()
        let output = Pipe()
        let error = Pipe()
        process.executableURL = cli
        process.arguments = arguments
        process.standardOutput = output
        process.standardError = error
        guard (try? process.run()) != nil else { return (false, Data(), "Figxit's engine could not start") }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        let message = String(data: error.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        process.waitUntilExit()
        return (process.terminationStatus == 0, data, message.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    private static func readExtras() -> [Extra]? {
        let result = Self.runEngine(["extras", "--json"])
        return try? JSONDecoder().decode([Extra].self, from: result.output)
    }

    private func refreshExtras() {
        extraList = Self.readExtras() ?? []
        fillExtras()
    }

    private func checkedRelease(for extra: Extra) -> ExtraCheck? {
        guard extra.state != "missing", let check = checks[extra.name] else { return nil }
        let note = check.version.map { extra.name == "tldr" ? "Pages of \($0)" : "v\($0)" }
        guard note == extra.note, check.revision == extra.revision else { return nil }
        return check
    }

    private func fillExtras() {
        let rows = extraList.map { extra -> NSView in
            let check = checkedRelease(for: extra)
            let outdated = check?.updateAvailable ?? (extra.state == "outdated")
            let installed = extra.state != "missing" && !outdated
            var notice: Panel.Notice?
            let detail: String
            if let failure = failures[extra.name] {
                detail = failure
            } else if let activity = pending[extra.name] {
                detail = activity
            } else if let check, outdated {
                detail = extra.name == "tldr" ? "Updated pages available: \(check.latest)." : "Update available: v\(check.latest)."
            } else if installed {
                if check != nil { notice = upToDateNotices[extra.name] }
                detail = "\(extra.note.map { "\($0). " } ?? "Installed. ")\(Self.megabytes(extra.size)) on disk."
            } else if extra.state == "outdated" {
                detail = "\(extra.note.map { "\($0). " } ?? "")A new version is available. \(Self.megabytes(extra.bytes)) download."
            } else if extra.size == 0 {
                detail = "\(extra.note.map { "\($0). " } ?? "")\(Self.megabytes(extra.bytes)) download."
            } else {
                detail = "\(extra.note.map { "\($0). " } ?? "")\(Self.megabytes(extra.bytes)) download, \(Self.megabytes(extra.size)) on disk."
            }
            var trailing: [NSView] = []
            if pending[extra.name] != nil {
                let spinner = NSProgressIndicator()
                spinner.style = .spinning
                spinner.controlSize = .small
                spinner.startAnimation(nil)
                trailing.append(spinner)
            } else {
                if extra.name == "carapace", extra.state != "missing" {
                    let checkButton = makeCheckButton(for: extra)
                    trailing.append(checkButton)
                } else if extra.name == "tldr", extra.state != "missing" {
                    let checkButton = makeCheckButton(for: extra)
                    checkButton.toolTip = "Check the latest official tldr-pages release on GitHub."
                    trailing.append(checkButton)
                }
                let title = installed ? "Remove" : outdated ? "Update" : "Download"
                let button = NSButton(title: title, target: self, action: #selector(changeExtra(_:)))
                button.bezelStyle = .rounded
                button.identifier = NSUserInterfaceItemIdentifier(extra.name)
                if installed {
                    button.hasDestructiveAction = true
                    button.attributedTitle = NSAttributedString(string: title, attributes: [
                        .foregroundColor: NSColor.systemRed,
                        .font: button.font ?? NSFont.systemFont(ofSize: NSFont.systemFontSize),
                    ])
                } else {
                    let symbol = outdated ? "arrow.triangle.2.circlepath" : "icloud.and.arrow.down"
                    button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
                    button.imagePosition = .imageLeading
                }
                trailing.append(button)
            }
            return Panel.row(icon: extra.icon, tint: extra.tint, title: extra.title, tag: extra.title == extra.name ? nil : extra.name, detail: detail, trailing: trailing, info: extra.info, notice: notice)
        }
        Panel.fill(extras, rows)
        extrasCard?.isHidden = rows.isEmpty
    }

    private func makeCheckButton(for extra: Extra) -> NSButton {
        let button = NSButton(title: "Check for Updates", target: self, action: #selector(checkExtra(_:)))
        button.bezelStyle = .rounded
        button.identifier = NSUserInterfaceItemIdentifier(extra.name)
        return button
    }

    @objc private func checkExtra(_ sender: NSButton) {
        guard let name = sender.identifier?.rawValue, pending[name] == nil,
              extraList.contains(where: { $0.name == name && $0.state != "missing" }) else { return }
        pending[name] = "Checking for updates…"
        failures[name] = nil
        fillExtras()
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Self.runEngine([name, "check", "--json"])
            let check = try? JSONDecoder().decode(ExtraCheck.self, from: result.output)
            // The periodic updater may have replaced the installed extra during the request.
            let row = Self.readExtras()?.first { $0.name == name }
            DispatchQueue.main.async {
                self.pending[name] = nil
                if let row, let index = self.extraList.firstIndex(where: { $0.name == name }) {
                    self.extraList[index] = row
                }
                if result.ok, let check, row != nil {
                    self.checks[name] = check
                    let version = check.version ?? check.latest
                    let label = name == "tldr" ? version : "v\(version)"
                    self.upToDateNotices[name] = check.updateAvailable ? nil : ("Up to date (\(label)).", .now() + .seconds(3))
                } else {
                    self.failures[name] = result.error.isEmpty ? "Could not check for updates." : result.error
                }
                self.fillExtras()
            }
        }
    }

    @objc private func changeExtra(_ sender: NSButton) {
        guard let name = sender.identifier?.rawValue, pending[name] == nil,
              let extra = extraList.first(where: { $0.name == name }) else { return }
        let outdated = checkedRelease(for: extra)?.updateAvailable ?? (extra.state == "outdated")
        let action = extra.state != "missing" && !outdated ? "remove" : "add"
        failures[name] = nil
        pending[name] = action == "add" ? "Downloading \(Self.megabytes(extra.bytes))…" : "Removing…"
        fillExtras()
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Self.runEngine(["extras", action, name])
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.pending[name] = nil
                if result.ok {
                    self.checks[name] = nil
                    self.upToDateNotices[name] = nil
                } else {
                    let message = result.error.hasPrefix("figxit: ") ? String(result.error.dropFirst(8)) : result.error
                    self.failures[name] = message.isEmpty ? "Could not \(action == "add" ? "download" : "remove") \(name)." : message.prefix(1).uppercased() + message.dropFirst()
                }
                self.refreshExtras()
            }
        }
    }

    @objc private func toggleZed() {
        guard zed.state == .on else {
            Caret.turnOff()
            return reload()
        }
        zed.isEnabled = false
        Caret.turnOn { [weak self] error in
            self?.zed.isEnabled = true
            if let error = error {
                Caret.turnOff()
                let alert = NSAlert()
                alert.messageText = "The Zed and Herdr terminals option could not be turned on"
                alert.informativeText = error
                NSApp.activate(ignoringOtherApps: true)
                alert.runModal()
            }
            self?.reload()
        }
    }

    @objc private func toggleMenuBar() {
        Install.showMenuBarIcon = menuBar.state == .on
        onMenuBarVisibilityChanged?(Install.showMenuBarIcon)
    }

    @objc private func changeTheme() {
        let cases = PopupTheme.allCases
        if cases.indices.contains(theme.selectedSegment) { PopupTheme.current = cases[theme.selectedSegment] }
        reload()
    }

    @objc private func toggleCompact() {
        ListMetrics.compactEnabled = compact.state == .on
        reload()
    }

    @objc private func toggleUpdates() {
        updater?.automaticallyChecksForUpdates = updates.state == .on
        reload()
    }

    @objc private func toggleLogin() {
        do {
            if login.state == .on {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
        } catch {
            let alert = NSAlert()
            alert.messageText = "Launch at Login could not be changed"
            alert.informativeText = error.localizedDescription
            NSApp.activate(ignoringOtherApps: true)
            alert.runModal()
        }
        reload()
    }
}
