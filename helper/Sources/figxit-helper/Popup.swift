import AppKit

final class PopupPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

enum IconStore {
    static let glyphBox: CGFloat = 13
    private static var cache: [String: NSImage] = [:]
    private static var inked: [String: NSImage] = [:]
    private static let directory: URL? = {
        if let override = ProcessInfo.processInfo.environment["FIGXIT_ICONS"] {
            return URL(fileURLWithPath: override)
        }
        return Bundle.main.resourceURL?.appendingPathComponent("icons")
    }()

    static func color(hex: String?) -> NSColor {
        guard let hex = hex, hex.count == 6, let value = UInt32(hex, radix: 16) else { return .systemGray }
        return NSColor(
            srgbRed: CGFloat((value >> 16) & 0xFF) / 255,
            green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255,
            alpha: 1
        )
    }

    static func luminance(_ color: NSColor) -> CGFloat {
        guard let c = color.usingColorSpace(.sRGB) else { return 0 }
        return 0.2126 * c.redComponent + 0.7152 * c.greenComponent + 0.0722 * c.blueComponent
    }

    static func glyph(_ name: String) -> NSImage? {
        if let hit = cache[name] { return hit }
        var image: NSImage?
        if name.hasPrefix("sf:") {
            image = symbol(String(name.dropFirst(3)))
        } else if name.hasPrefix("brand:"), let directory = directory,
                  let svg = NSImage(contentsOf: directory.appendingPathComponent(String(name.dropFirst(6)) + ".svg")) {
            let scale = glyphBox / max(svg.size.width, svg.size.height, 1)
            svg.size = NSSize(width: (svg.size.width * scale).rounded(), height: (svg.size.height * scale).rounded())
            image = svg
        }
        cache[name] = image
        return image
    }

    static func symbol(_ name: String) -> NSImage? {
        func sized(_ points: CGFloat) -> NSImage? {
            NSImage(systemSymbolName: name, accessibilityDescription: nil)?
                .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: points, weight: .semibold))
        }
        guard let natural = sized(11) else { return nil }
        return sized(11 * glyphBox / max(natural.size.width, natural.size.height, 1)) ?? natural
    }

    static func inked(_ name: String, dark: Bool) -> NSImage? {
        let key = "\(name)|\(dark)"
        if let hit = inked[key] { return hit }
        guard let glyph = glyph(name) else { return nil }
        let image = tinted(glyph, color: dark ? NSColor.black.withAlphaComponent(0.85) : .white)
        inked[key] = image
        return image
    }

    static func tinted(_ image: NSImage, color: NSColor) -> NSImage {
        NSImage(size: image.size, flipped: false) { rect in
            image.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1)
            color.set()
            rect.fill(using: .sourceIn)
            return true
        }
    }
}

struct ListMetrics {
    let rowHeight: CGFloat
    let inset: CGFloat
    let tile: CGFloat
    let tileRadius: CGFloat
    let tileX: CGFloat
    let labelOffset: CGFloat
    let rowRadius: CGFloat
    let minWidth: CGFloat
    let detailGap: CGFloat
    let corner: CGFloat
    let labelFont: NSFont
    let detailFont: NSFont

    static let regular = ListMetrics(
        rowHeight: 28, inset: 5, tile: 20, tileRadius: 5.5, tileX: 7, labelOffset: 36, rowRadius: 6,
        minWidth: 260, detailGap: 16, corner: 12,
        labelFont: .monospacedSystemFont(ofSize: 13, weight: .medium),
        detailFont: .systemFont(ofSize: 12)
    )

    static let compact = ListMetrics(
        rowHeight: 20, inset: 3, tile: 15, tileRadius: 4, tileX: 4, labelOffset: 25, rowRadius: 4,
        minWidth: 180, detailGap: 10, corner: 8,
        labelFont: .monospacedSystemFont(ofSize: 11.5, weight: .medium),
        detailFont: .systemFont(ofSize: 10.5)
    )

    static var compactEnabled: Bool {
        get { UserDefaults.standard.bool(forKey: "compact") }
        set { UserDefaults.standard.set(newValue, forKey: "compact") }
    }

    static var current: ListMetrics { compactEnabled ? compact : regular }
}

enum PopupTheme: String, CaseIterable {
    case system, light, dark
    static let didChange = Notification.Name("FigxitPopupThemeDidChange")

    static var current: PopupTheme {
        get { UserDefaults.standard.string(forKey: "theme").flatMap(PopupTheme.init(rawValue:)) ?? .system }
        set {
            guard newValue != current else { return }
            UserDefaults.standard.set(newValue.rawValue, forKey: "theme")
            NotificationCenter.default.post(name: didChange, object: nil)
        }
    }

    var title: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }

    var tint: NSColor? {
        switch self {
        case .system: return nil
        case .light: return NSColor(white: 1, alpha: 0.6)
        case .dark: return NSColor(white: 0.08, alpha: 0.6)
        }
    }

    var appearance: NSAppearance? {
        switch self {
        case .system: return nil
        case .light: return NSAppearance(named: .aqua)
        case .dark: return NSAppearance(named: .darkAqua)
        }
    }
}

final class ListView: NSView {
    static let maxWidth: CGFloat = 580
    static let detailColor = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            ? NSColor(white: 1, alpha: 0.5)
            : .secondaryLabelColor
    }
    var background: NSColor?
    private(set) var metrics = ListMetrics.current
    private var rows: [PopupRowText] = []
    private(set) var preferredWidth = ListMetrics.current.minWidth
    private(set) var selected = -1
    private var measuredWidth: CGFloat?
    private var expansion: PopupRowText.Expansion?
    private(set) var progress: CGFloat = 0

    var expandableItem: Item? {
        guard let measuredWidth, selected >= 0, rows[selected].isTruncated(at: measuredWidth) else { return nil }
        return rows[selected].item
    }
    var collapsedHeight: CGFloat { CGFloat(rows.count) * metrics.rowHeight + 2 * metrics.inset }
    var extraHeight: CGFloat { expansion?.extraHeight ?? 0 }
    var contentHeight: CGFloat { collapsedHeight + progress * extraHeight }

    override var isFlipped: Bool { true }

    func setItems(_ items: [Item], metrics m: ListMetrics) {
        guard m.rowHeight != metrics.rowHeight || !rows.elementsEqual(items, by: { $0.item == $1 }) else { return }
        metrics = m
        rows = items.map { PopupRowText($0, metrics: m) }
        preferredWidth = min(Self.maxWidth, rows.reduce(m.minWidth) { max($0, $1.preferredWidth) })
        measuredWidth = nil
    }

    func highlight(_ index: Int, at width: CGFloat) {
        let index = rows.indices.contains(index) ? index : -1
        guard selected != index || measuredWidth != width else { return }
        if measuredWidth == width && progress == 0 {
            if rows.indices.contains(selected) { setNeedsDisplay(rowRect(selected)) }
            if index >= 0 { setNeedsDisplay(rowRect(index)) }
        } else {
            needsDisplay = true
        }
        selected = index
        measuredWidth = width
        expansion = nil
    }

    func reveal(_ value: CGFloat) {
        // Fast navigation only tests the single-line fit. Lay out the full text once the dwell ends.
        if value == 0 {
            expansion = nil
        } else if expansion == nil, let measuredWidth, selected >= 0 {
            expansion = rows[selected].expansion(at: measuredWidth)
        }
        guard value != progress else { return }
        progress = value
        needsDisplay = true
    }

    /// A still image shows the highlighted row as it looks after the dwell and animation.
    convenience init(previewing items: [Item]) {
        self.init(frame: .zero)
        setItems(items, metrics: .current)
        highlight(0, at: preferredWidth)
        reveal(1)
        setFrameSize(NSSize(width: preferredWidth, height: contentHeight))
    }

    private func drawIcon(_ item: Item, in row: NSRect) {
        guard let name = item.icon else { return }
        let tint = IconStore.color(hex: item.tint)
        guard let image = IconStore.inked(name, dark: IconStore.luminance(tint) > 0.72) else { return }
        let tile = NSRect(x: row.minX + metrics.tileX, y: row.midY - metrics.tile / 2, width: metrics.tile, height: metrics.tile)
        let path = NSBezierPath(roundedRect: tile, xRadius: metrics.tileRadius, yRadius: metrics.tileRadius)
        tint.setFill()
        path.fill()
        NSColor.white.withAlphaComponent(0.18).setStroke()
        path.lineWidth = 0.5
        path.stroke()
        let scale = min(1, metrics.tile / ListMetrics.regular.tile)
        let glyph = NSSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
        let target = backingAlignedRect(NSRect(
            x: tile.midX - glyph.width / 2,
            y: tile.midY - glyph.height / 2,
            width: glyph.width,
            height: glyph.height
        ), options: .alignAllEdgesNearest)
        image.draw(in: target, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }

    func rowRect(_ index: Int) -> NSRect {
        let extra = progress * extraHeight
        return NSRect(x: metrics.inset, y: metrics.inset + CGFloat(index) * metrics.rowHeight + (index > selected ? extra : 0),
                      width: bounds.width - 2 * metrics.inset, height: metrics.rowHeight + (index == selected ? extra : 0))
    }

    override func draw(_ dirtyRect: NSRect) {
        if let background = background {
            background.setFill()
            bounds.fill()
        }
        for (index, text) in rows.enumerated() {
            let row = rowRect(index)
            guard row.intersects(dirtyRect) else { continue }
            let active = index == selected
            if active {
                NSColor.controlAccentColor.setFill()
                NSBezierPath(roundedRect: row, xRadius: metrics.rowRadius, yRadius: metrics.rowRadius).fill()
            }
            let firstLine = NSRect(x: row.minX, y: row.minY, width: row.width, height: metrics.rowHeight)
            drawIcon(text.item, in: firstLine)
            text.draw(in: row, active: active, expansion: active ? expansion : nil, progress: active ? progress : 0)
        }
    }
}

/// Repositioning the panel or refreshing the same highlighted candidate must not restart its dwell.
struct PopupDisclosure {
    static let delay: TimeInterval = 0.4
    static let duration: TimeInterval = 0.18
    private var target: Item?
    private var startsAt: TimeInterval = 0

    mutating func focus(_ item: Item?, now: TimeInterval) -> Bool {
        guard target != item else { return false }
        target = item
        startsAt = now + Self.delay
        return true
    }

    func progress(at now: TimeInterval, reduceMotion: Bool) -> CGFloat {
        guard target != nil, now >= startsAt else { return 0 }
        if reduceMotion { return 1 }
        let t = CGFloat(min(1, (now - startsAt) / Self.duration))
        return t * t * (3 - 2 * t)
    }
}

/// AppKit screen coordinates. Interpolating the two fitted frames avoids a jump halfway through
/// expansion if the full row only fits above the caret.
struct PopupAnchor {
    let x: CGFloat
    let below: CGFloat
    let above: CGFloat
    let visible: CGRect

    private func fitted(width: CGFloat, height: CGFloat) -> NSRect {
        let bottomEdge = min(visible.maxY, max(visible.minY, below))
        let topEdge = min(visible.maxY, max(visible.minY, above))
        let lowerRoom = bottomEdge - visible.minY
        let upperRoom = visible.maxY - topEdge
        let useLower = height <= lowerRoom || (height > upperRoom && lowerRoom >= upperRoom)
        let h = min(height, useLower ? lowerRoom : upperRoom)
        return NSRect(x: max(visible.minX, min(x, visible.maxX - width)),
                      y: useLower ? bottomEdge - h : topEdge, width: width, height: h)
    }

    func frame(width: CGFloat, collapsed: CGFloat, extra: CGFloat, progress: CGFloat) -> NSRect {
        let start = fitted(width: width, height: collapsed)
        guard extra > 0, progress > 0 else { return start }
        let end = fitted(width: width, height: collapsed + extra)
        return NSRect(x: start.minX, y: start.minY + (end.minY - start.minY) * progress,
                      width: width, height: start.height + (end.height - start.height) * progress)
    }
}

final class PopupController {
    private let panel: PopupPanel
    private let list = ListView()
    private let viewport = NSScrollView()
    private var anchor: PopupAnchor?
    private var disclosure = PopupDisclosure()
    private var revealTimer: Timer?
    private var glass: NSView?
    private var fallback: NSVisualEffectView?
    private var width: CGFloat = 0
    static let widthStep: CGFloat = 20
    static let fade: TimeInterval = 0.08

    init() {
        panel = PopupPanel(
            contentRect: NSRect(x: 0, y: 0, width: 240, height: 100),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isFloatingPanel = true
        panel.level = .popUpMenu
        panel.hasShadow = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hidesOnDeactivate = false
        panel.ignoresMouseEvents = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        panel.animationBehavior = .none

        viewport.autoresizingMask = [.width, .height]
        viewport.drawsBackground = false
        viewport.borderType = .noBorder
        viewport.scrollerStyle = .overlay
        viewport.autohidesScrollers = true
        viewport.documentView = list
        let glassOn = UserDefaults.standard.object(forKey: "glass") as? Bool ?? true
        if #available(macOS 26.0, *), glassOn {
            let glass = NSGlassEffectView()
            glass.cornerRadius = 12
            glass.contentView = viewport
            panel.contentView = glass
            self.glass = glass
        } else {
            let background = NSVisualEffectView()
            background.material = .menu
            background.state = .active
            background.blendingMode = .behindWindow
            background.wantsLayer = true
            background.layer?.cornerRadius = 9
            background.layer?.masksToBounds = true
            background.layer?.borderWidth = 0.5
            background.layer?.borderColor = NSColor.separatorColor.cgColor
            background.addSubview(viewport)
            panel.contentView = background
            fallback = background
        }
    }

    func show(items: [Item], selected: Int, placement: Placement) {
        guard !items.isEmpty else { return hide() }
        let opening = !panel.isVisible
        let metrics = opening ? ListMetrics.current : list.metrics
        if opening {
            applyMetrics(metrics)
            applyTheme(.current)
        }
        let primary = Geometry.primaryHeight()
        let caret = CGRect(x: placement.x, y: placement.yTop, width: 1, height: placement.yBelow - placement.yTop)
        guard let visible = (Geometry.screen(containing: caret) ?? NSScreen.main)?.visibleFrame else { return hide() }
        anchor = PopupAnchor(x: placement.x, below: primary - placement.yBelow - 2,
                             above: primary - placement.yTop + 2, visible: visible)
        list.setItems(items, metrics: metrics)
        let rounded = (list.preferredWidth / Self.widthStep).rounded(.up) * Self.widthStep
        width = min(visible.width, ListView.maxWidth, max(opening ? 0 : width, rounded))
        highlight(selected)
        guard opening else { return }
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = Self.fade
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            panel.animator().alphaValue = 1
        }
    }

    private func applyMetrics(_ metrics: ListMetrics) {
        if #available(macOS 26.0, *), let glass = glass as? NSGlassEffectView {
            glass.cornerRadius = metrics.corner
        }
        fallback?.layer?.cornerRadius = metrics.corner - 3
    }

    private func applyTheme(_ theme: PopupTheme) {
        panel.appearance = theme.appearance
        if #available(macOS 26.0, *), let glass = glass as? NSGlassEffectView {
            glass.tintColor = theme.tint
        }
        guard let fallback = fallback else { return }
        fallback.effectiveAppearance.performAsCurrentDrawingAppearance {
            fallback.layer?.borderColor = NSColor.separatorColor.cgColor
        }
    }

    func select(_ index: Int) {
        guard panel.isVisible, index != list.selected else { return }
        highlight(index)
    }

    private func highlight(_ index: Int) {
        let moved = list.selected != index
        list.highlight(index, at: width)
        let target = list.expandableItem
        let changed = disclosure.focus(target, now: ProcessInfo.processInfo.systemUptime)
        if changed {
            revealTimer?.invalidate()
            revealTimer = nil
            if target != nil {
                let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
                let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] timer in
                    guard let self, self.revealTimer === timer else { return timer.invalidate() }
                    let progress = self.disclosure.progress(at: ProcessInfo.processInfo.systemUptime, reduceMotion: reduceMotion)
                    self.list.reveal(progress)
                    self.fitPanel()
                    if progress >= 1 {
                        timer.invalidate()
                        self.revealTimer = nil
                    }
                }
                timer.fireDate = Date(timeIntervalSinceNow: PopupDisclosure.delay)
                revealTimer = timer
                RunLoop.main.add(timer, forMode: .common)
            }
        }
        list.reveal(changed ? 0 : list.progress)
        fitPanel(followSelection: moved || changed)
    }

    private func fitPanel(followSelection: Bool = false) {
        guard let anchor else { return }
        let frame = anchor.frame(width: width, collapsed: list.collapsedHeight, extra: list.extraHeight, progress: list.progress)
        let size = NSSize(width: width, height: list.contentHeight)
        let resized = panel.frame.size != frame.size || list.frame.size != size
        if panel.frame != frame { panel.setFrame(frame, display: false) }
        if let content = panel.contentView, viewport.superview === content, viewport.frame != content.bounds {
            viewport.frame = content.bounds
        }
        if list.frame.size != size { list.setFrameSize(size) }
        // Keep normal popups click-through. A description taller than the available screen can
        // still be read by scrolling the document without taking keyboard focus from the terminal.
        let overflow = size.height > frame.height + 0.5
        if panel.ignoresMouseEvents == overflow { panel.ignoresMouseEvents = !overflow }
        if viewport.hasVerticalScroller != overflow { viewport.hasVerticalScroller = overflow }
        if overflow, list.selected >= 0, followSelection || resized {
            var row = list.rowRect(list.selected)
            row.size.height = min(row.height, viewport.contentSize.height)
            list.scrollToVisible(row)
        }
    }

    func hide() {
        revealTimer?.invalidate()
        revealTimer = nil
        _ = disclosure.focus(nil, now: 0)
        list.reveal(0)
        anchor = nil
        panel.orderOut(nil)
        panel.alphaValue = 1
    }
}
