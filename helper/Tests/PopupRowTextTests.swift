import AppKit
import XCTest
@testable import figxit_helper

final class PopupRowTextTests: XCTestCase {
    private func row(_ label: String, _ detail: String? = nil, dim: [[Int]]? = nil, metrics: ListMetrics = .regular) -> PopupRowText {
        PopupRowText(Item(label: label, detail: detail, icon: nil, tint: nil, dim: dim), metrics: metrics)
    }

    func testOverflowUsesActualWidthIncludingChromeAndOnlyOneGap() throws {
        for m in [ListMetrics.regular, .compact] {
            let chrome = 2 * m.inset + m.labelOffset + 10
            let label = row("status", metrics: m)
            let detail = row("", "Show changes", metrics: m)
            let both = row("status", "Show changes", metrics: m)
            XCTAssertEqual(both.preferredWidth, label.preferredWidth + detail.preferredWidth - chrome + m.detailGap, accuracy: 0.001)
            XCTAssertNil(both.expansion(at: both.preferredWidth))
            // Both fit individually, but the last character no longer fits beside the label.
            let width = both.preferredWidth - 1
            XCTAssertNil(label.expansion(at: width))
            XCTAssertNil(detail.expansion(at: width))
            XCTAssertGreaterThan(try XCTUnwrap(both.expansion(at: width)).extraHeight, m.detailFont.pointSize)
            XCTAssertNil(row("", "", metrics: m).expansion(at: 0))
        }
    }

    func testDescriptionWithoutLabelCanUseTheWholeTextArea() {
        let text = "Output format"
        let m = ListMetrics.compact
        let detail = row("", text, metrics: m)
        let ink = (text as NSString).size(withAttributes: [.font: m.detailFont]).width
        let width = 2 * m.inset + m.labelOffset + 10 + ceil(ink)
        XCTAssertNil(detail.expansion(at: width))
        XCTAssertNotNil(detail.expansion(at: width - 2))
    }

    func testExplicitLineBreaksExpandEvenWhenThePreviewFits() throws {
        let width: CGFloat = 450
        for text in ["one\ntwo", "one\r\ntwo", "one\u{2028}two", "one\n"] {
            XCTAssertGreaterThan(try XCTUnwrap(row(text).expansion(at: width)).extraHeight, 5)
            XCTAssertGreaterThan(try XCTUnwrap(row("", text).expansion(at: width)).extraHeight, 5)
        }
        let two = try XCTUnwrap(row("one\ntwo").expansion(at: width))
        let three = try XCTUnwrap(row("one\n\ntwo").expansion(at: width))
        XCTAssertGreaterThan(three.extraHeight, two.extraHeight + 5)
    }

    func testUnbrokenTokensAndCJKWrapToAdditionalLinesAtNarrowerWidths() throws {
        for token in [String(repeating: "abcdef012345", count: 8), String(repeating: "説明文", count: 24)] {
            for candidate in [row(token), row("", token), row("option", token)] {
                let wide = try XCTUnwrap(candidate.expansion(at: 270))
                let narrow = try XCTUnwrap(candidate.expansion(at: 150))
                XCTAssertGreaterThan(narrow.extraHeight, wide.extraHeight + ListMetrics.regular.rowHeight)
            }
        }
    }

    // Compare coverage, not colors or a particular OS's font rasterization. This exercises the
    // same flipped drawing surface as the popup without a window, a screen, or a running app.
    private func coverage(of text: PopupRowText, listWidth: Int) -> [Int] {
        let m = ListMetrics.regular
        let height = Int(m.rowHeight)
        var pixels = [UInt8](repeating: 0, count: listWidth * height * 4)
        pixels.withUnsafeMutableBytes { bytes in
            let cg = CGContext(data: bytes.baseAddress, width: listWidth, height: height, bitsPerComponent: 8,
                               bytesPerRow: listWidth * 4, space: CGColorSpaceCreateDeviceRGB(),
                               bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)!
            cg.translateBy(x: 0, y: CGFloat(height))
            cg.scaleBy(x: 1, y: -1)
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            NSGraphicsContext.current = NSGraphicsContext(cgContext: cg, flipped: true)
            text.draw(in: NSRect(x: m.inset, y: 0, width: CGFloat(listWidth) - 2 * m.inset, height: m.rowHeight),
                      active: true, expansion: nil, progress: 0)
        }
        return (0..<listWidth).map { x in
            (0..<height).reduce(0) { $0 + Int(pixels[4 * ($1 * listWidth + x) + 3]) }
        }
    }

    func testTinyDetailIsDrawnWhenItFitsButNotWhenPartiallyHidden() {
        let label = row("x")
        let both = row("x", "ii")
        let width = Int(ceil(both.preferredWidth))
        XCTAssertNotEqual(coverage(of: label, listWidth: width), coverage(of: both, listWidth: width))
        XCTAssertEqual(coverage(of: label, listWidth: width - 2), coverage(of: both, listWidth: width - 2))
    }

    func testDimRangeAfterSurrogatePairDimsOnlyTheLastLetter() {
        let plain = coverage(of: row("😀MM"), listWidth: 200)
        let dim = coverage(of: row("😀MM", dim: [[3, 1], [2, .max], [-1, 1]]), listWidth: 200)
        let lastLetter = Int(floor(row("😀M").preferredWidth - ListMetrics.regular.inset - 10))
        XCTAssertEqual(plain[..<lastLetter], dim[..<lastLetter])
        XCTAssertGreaterThan(plain[lastLetter...].reduce(0, +), dim[lastLetter...].reduce(0, +))
    }
}
