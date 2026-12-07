import AppKit

final class InfoIcon: NSImageView {
    private static let badgeFill = NSColor(name: nil) { appearance in
        let dark = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        return NSColor(white: dark ? 0.22 : 0.97, alpha: 1)
    }

    private let explanation: String
    private var badge: NSView?

    init(title: String, explanation: String) {
        self.explanation = explanation
        super.init(frame: .zero)
        image = NSImage(systemSymbolName: "info.circle", accessibilityDescription: nil)
        // On macOS 14+ an unclipped image view's visibleRect can include the whole window.
        clipsToBounds = true
        symbolConfiguration = .init(pointSize: 12, weight: .regular)
        contentTintColor = .secondaryLabelColor
        setAccessibilityElement(true)
        setAccessibilityLabel("About \(title)")
        setAccessibilityHelp(explanation)
        setContentCompressionResistancePriority(.required, for: .horizontal)
        setContentHuggingPriority(.required, for: .horizontal)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.inVisibleRect, .mouseEnteredAndExited, .activeInKeyWindow], owner: self, userInfo: nil))
        NotificationCenter.default.addObserver(self, selector: #selector(themeChanged(_:)), name: PopupTheme.didChange, object: nil)
    }

    required init?(coder: NSCoder) { nil }

    private func badgeView(width: CGFloat) -> NSView {
        if let badge, badge.frame.width == width { return badge }
        let label = NSTextField(wrappingLabelWithString: explanation)
        label.font = .systemFont(ofSize: 13)
        label.textColor = .labelColor
        label.preferredMaxLayoutWidth = width - 16
        let height = ceil(label.intrinsicContentSize.height)
        let view = NSBox(frame: NSRect(x: 0, y: 0, width: width, height: height + 8))
        view.boxType = .custom
        view.titlePosition = .noTitle
        view.cornerRadius = 6
        view.borderWidth = 1
        view.borderColor = .separatorColor
        view.fillColor = Self.badgeFill
        view.contentViewMargins = NSSize(width: 7, height: 3)
        view.contentView = label
        badge = view
        return view
    }

    override func mouseEntered(with event: NSEvent) {
        guard let host = window?.contentView, badge?.superview == nil else { return }
        let anchor = convert(bounds, to: host)
        let area = host.bounds.intersection(host.visibleRect).insetBy(dx: 4, dy: 4)
        let width = min(320, 2 * min(anchor.midX - area.minX, area.maxX - anchor.midX))
        guard width > 16 else { return }
        let view = badgeView(width: width)
        view.appearance = PopupTheme.current.appearance
        let y = host.isFlipped ? anchor.minY - 5 - view.frame.height : anchor.maxY + 5
        view.setFrameOrigin(NSPoint(x: anchor.midX - width / 2, y: y))
        host.addSubview(view, positioned: .above, relativeTo: nil)
    }

    override func mouseExited(with event: NSEvent) { badge?.removeFromSuperview() }

    @objc private func themeChanged(_ notification: Notification) {
        guard let badge, badge.superview != nil else { return }
        badge.appearance = PopupTheme.current.appearance
    }

    @objc private func windowResigned(_ notification: Notification) { badge?.removeFromSuperview() }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
        badge?.removeFromSuperview()
        if let window { NotificationCenter.default.removeObserver(self, name: NSWindow.didResignKeyNotification, object: window) }
        super.viewWillMove(toWindow: newWindow)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let window {
            NotificationCenter.default.addObserver(self, selector: #selector(windowResigned(_:)), name: NSWindow.didResignKeyNotification, object: window)
        }
    }
}
