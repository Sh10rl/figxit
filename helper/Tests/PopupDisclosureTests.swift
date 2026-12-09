import AppKit
import XCTest
@testable import figxit_helper

final class PopupDisclosureTests: XCTestCase {
    private func item(_ label: String, _ detail: String) -> Item {
        Item(label: label, detail: detail, icon: nil, tint: nil, dim: nil)
    }

    @MainActor func testHighlightExpandsTheClippedRowToItsFullHeightImmediately() throws {
        let rows = [item("--all", "All files"), item("--all --long", String(repeating: "file permissions and ownership; ", count: 8)), item("--tree", "Tree view")]
        for m in [ListMetrics.regular, .compact] {
            let list = ListView(frame: NSRect(x: 0, y: 0, width: 360, height: 100))
            list.setItems(rows, metrics: m)
            let above = list.rowRect(0), middle = list.rowRect(1), below = list.rowRect(2)
            let expansion = try XCTUnwrap(PopupRowText(rows[1], metrics: m).expansion(at: 360))
            list.highlight(1, at: 360)
            XCTAssertEqual(list.rowRect(0), above)
            XCTAssertEqual(list.rowRect(1).minY, middle.minY)
            XCTAssertEqual(list.rowRect(1).height, middle.height + expansion.extraHeight)
            XCTAssertEqual(list.rowRect(2).minY, list.rowRect(1).maxY, accuracy: 0.001)
            XCTAssertEqual(list.rowRect(2).height, below.height)
            XCTAssertEqual(list.contentHeight, list.rowRect(2).maxY + m.inset, accuracy: 0.001)
            for index in [2, -1] {
                list.highlight(1, at: 360)
                list.highlight(index, at: 360)
                XCTAssertEqual(list.rowRect(1), middle)
                XCTAssertEqual(list.rowRect(2), below)
                XCTAssertEqual(list.contentHeight, below.maxY + m.inset)
            }
        }
    }

    @MainActor func testMovingBetweenClippedRowsAndRefreshingTheSameSlotReplacesTheExpansion() {
        let m = ListMetrics.regular, long = String(repeating: "file permissions and ownership; ", count: 8)
        let first = item("--first", long), second = item("--second", long)
        let list = ListView(frame: NSRect(x: 0, y: 0, width: 360, height: 100))
        list.setItems([first, second], metrics: m)
        list.highlight(0, at: 360)
        XCTAssertGreaterThan(list.rowRect(0).height, m.rowHeight)
        list.highlight(1, at: 360)
        XCTAssertEqual(list.rowRect(0).height, m.rowHeight)
        XCTAssertGreaterThan(list.rowRect(1).height, m.rowHeight)
        list.setItems([first, item("--second", "Updated")], metrics: m)
        list.highlight(1, at: 360)
        XCTAssertEqual(list.rowRect(1).height, m.rowHeight)
    }

    func testAnchorGrowsDownWhenThereIsRoomAndKeepsOversizeFramesOnScreen() {
        let screen = NSRect(x: -800, y: -80, width: 800, height: 600)
        let roomy = PopupAnchor(x: -400, below: 380, above: 402, visible: screen)
        for height: CGFloat in [90, 240] {
            let frame = roomy.frame(for: NSSize(width: 420, height: height))
            XCTAssertEqual(frame.maxY, roomy.below, accuracy: 0.001)
            XCTAssertEqual(frame.height, height)
            XCTAssertTrue(screen.contains(frame))
        }
        let low = PopupAnchor(x: -60, below: 40, above: 62, visible: screen)
        let start = low.frame(for: NSSize(width: 420, height: 90))
        let end = low.frame(for: NSSize(width: 420, height: 1090))
        XCTAssertEqual(start.maxY, low.below)
        XCTAssertEqual(end.minY, low.above)
        XCTAssertEqual(end.maxY, screen.maxY)
        XCTAssertTrue(screen.contains(end))
    }
}
