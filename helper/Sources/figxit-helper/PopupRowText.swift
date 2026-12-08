import AppKit

struct PopupRowText {
    let item: Item
    private let metrics: ListMetrics
    private let label: Field?
    private let detail: Field?
    private static let trailingInset: CGFloat = 10

    init(_ item: Item, metrics: ListMetrics) {
        self.item = item
        self.metrics = metrics
        label = Field(item.label, font: metrics.labelFont, isLabel: true, dim: item.dim)
        detail = item.detail.flatMap { Field($0, font: metrics.detailFont, isLabel: false, dim: nil) }
    }

    private var chrome: CGFloat { 2 * metrics.inset + metrics.labelOffset + Self.trailingInset }
    private var gap: CGFloat { label != nil && detail != nil ? metrics.detailGap : 0 }
    var preferredWidth: CGFloat { chrome + (label?.size.width ?? 0) + gap + (detail?.size.width ?? 0) }

    struct Expansion {
        let extraHeight: CGFloat
        fileprivate let label: Wrapped?
        fileprivate let detail: Wrapped?
        fileprivate let top: CGFloat
        fileprivate let detailTop: CGFloat
    }

    func isTruncated(at width: CGFloat) -> Bool {
        (label != nil || detail != nil) && (width < preferredWidth || label?.multiline == true || detail?.multiline == true)
    }

    func expansion(at width: CGFloat) -> Expansion? {
        guard isTruncated(at: width) else { return nil }
        let available = max(1, width - chrome)
        // A fitting label never moves or fades; only lay it out again if its text changes shape.
        let wrappedLabel = label.flatMap { $0.multiline || $0.size.width > available ? Wrapped($0, width: available) : nil }
        let wrappedDetail = detail.map { Wrapped($0, width: available) }
        let firstHeight = wrappedLabel?.firstHeight ?? label?.size.height ?? wrappedDetail!.firstHeight
        let top = max(0, (metrics.rowHeight - firstHeight) / 2)
        let labelHeight = wrappedLabel?.height ?? label?.size.height ?? 0
        let detailTop = top + labelHeight + (label != nil && detail != nil ? 2 : 0)
        let height = detailTop + (wrappedDetail?.height ?? 0) + top
        return Expansion(extraHeight: max(1, ceil(height - metrics.rowHeight)), label: wrappedLabel,
                         detail: wrappedDetail, top: top, detailTop: detailTop)
    }

    func draw(in row: NSRect, active: Bool, expansion: Expansion?, progress: CGFloat) {
        let left = row.minX + metrics.labelOffset
        let right = row.maxX - Self.trailingInset
        guard right > left, row.height > 0 else { return }
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSBezierPath(rect: NSRect(x: left, y: row.minY, width: right - left, height: row.height)).addClip()

        let p = expansion == nil ? 0 : min(1, max(0, progress))
        let midY = row.minY + metrics.rowHeight / 2
        let labelWidth = min(label?.size.width ?? 0, right - left)
        if expansion?.label == nil {
            label?.drawLine(x: left, midY: midY, width: labelWidth, active: active)
        }
        if p < 1 {
            withOpacity(1 - p) {
                if expansion?.label != nil {
                    label?.drawLine(x: left, midY: midY, width: labelWidth, active: active)
                }
                if let detail {
                    let width = min(detail.size.width, right - left - labelWidth - gap)
                    if width >= detail.size.width || width >= 24 {
                        detail.drawLine(x: right - width, midY: midY, width: width, active: active)
                    }
                }
            }
        }
        if let expansion, p > 0 {
            withOpacity(p) {
                expansion.label?.draw(at: NSPoint(x: left, y: row.minY + expansion.top))
                expansion.detail?.draw(at: NSPoint(x: left, y: row.minY + expansion.detailTop))
            }
        }
    }

    private func withOpacity(_ opacity: CGFloat, _ draw: () -> Void) {
        guard opacity < 1, let context = NSGraphicsContext.current?.cgContext else { return draw() }
        context.saveGState()
        context.setAlpha(opacity)
        context.beginTransparencyLayer(auxiliaryInfo: nil)
        draw()
        context.endTransparencyLayer()
        context.restoreGState()
    }

    /// A collapsed line and its original text. The same NSString drawing options measure and paint it.
    fileprivate struct Field {
        let selected: NSAttributedString
        private let normalLine: NSAttributedString
        private let selectedLine: NSAttributedString
        let size: NSSize
        let multiline: Bool

        private static let options: NSString.DrawingOptions = [.usesLineFragmentOrigin, .truncatesLastVisibleLine]
        private static let truncating: NSParagraphStyle = {
            let style = NSMutableParagraphStyle()
            style.lineBreakMode = .byTruncatingTail
            return style
        }()

        init?(_ text: String, font: NSFont, isLabel: Bool, dim: [[Int]]?) {
            guard !text.isEmpty else { return nil }
            let length = (text as NSString).length
            let firstBreak = (text as NSString).rangeOfCharacter(from: .newlines)
            multiline = firstBreak.location != NSNotFound
            func styled(_ active: Bool) -> NSAttributedString {
                let ink: NSColor = isLabel ? (active ? .white : .labelColor) : (active ? .white.withAlphaComponent(0.8) : ListView.detailColor)
                let result = NSMutableAttributedString(string: text, attributes: [.font: font, .foregroundColor: ink, .paragraphStyle: Self.truncating])
                if let dim {
                    let dimInk: NSColor = active ? .white.withAlphaComponent(0.6) : ListView.detailColor
                    for r in dim where r.count == 2 && r[0] >= 0 && r[0] <= length && r[1] > 0 && r[1] <= length - r[0] {
                        result.addAttribute(.foregroundColor, value: dimInk, range: NSRange(location: r[0], length: r[1]))
                    }
                }
                return result
            }
            func preview(_ full: NSAttributedString) -> NSAttributedString {
                guard firstBreak.location != NSNotFound else { return full }
                let prefix = NSMutableAttributedString(attributedString: full.attributedSubstring(from: NSRange(location: 0, length: firstBreak.location)))
                prefix.append(NSAttributedString(string: "…", attributes: full.attributes(at: firstBreak.location, effectiveRange: nil)))
                return prefix
            }
            selected = styled(true)
            normalLine = preview(styled(false))
            selectedLine = preview(selected)
            size = normalLine.boundingRect(with: NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude), options: Self.options).size
        }

        func drawLine(x: CGFloat, midY: CGFloat, width: CGFloat, active: Bool) {
            guard width > 0 else { return }
            let rect = NSRect(x: x, y: midY - size.height / 2, width: width, height: size.height)
            (active ? selectedLine : normalLine).draw(with: rect, options: Self.options)
        }
    }

    /// TextKit retains the line fragments and glyphs measured for this width throughout the animation.
    fileprivate final class Wrapped {
        private let storage: NSTextStorage
        private let layout = NSLayoutManager()
        private let glyphs: NSRange
        let height: CGFloat
        let firstHeight: CGFloat

        init(_ field: Field, width: CGFloat) {
            storage = NSTextStorage(attributedString: field.selected)
            storage.removeAttribute(.paragraphStyle, range: NSRange(location: 0, length: storage.length))
            let box = NSTextContainer(size: NSSize(width: width, height: CGFloat.greatestFiniteMagnitude))
            box.lineFragmentPadding = 0
            box.lineBreakMode = .byWordWrapping
            layout.addTextContainer(box)
            storage.addLayoutManager(layout)
            layout.ensureLayout(for: box)
            glyphs = layout.glyphRange(for: box)
            firstHeight = glyphs.length == 0 ? field.size.height : layout.lineFragmentRect(forGlyphAt: glyphs.location, effectiveRange: nil).height
            height = max(layout.usedRect(for: box).maxY, layout.extraLineFragmentRect.maxY)
        }

        func draw(at origin: NSPoint) {
            layout.drawGlyphs(forGlyphRange: glyphs, at: origin)
        }
    }
}
