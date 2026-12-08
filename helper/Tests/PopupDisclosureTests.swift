import AppKit
import XCTest
@testable import figxit_helper

final class PopupDisclosureTests: XCTestCase {
    private func item(_ label: String, _ detail: String) -> Item {
        Item(label: label, detail: detail, icon: nil, tint: nil, dim: nil)
    }

    func testSameHighlightSurvivesRefreshAndRevealsGradually() {
        let row = item("--all --long", "List files in long format")
        var dwell = PopupDisclosure()
        XCTAssertTrue(dwell.focus(row, now: 0))
        XCTAssertEqual(dwell.progress(at: 0.39, reduceMotion: false), 0)
        XCTAssertFalse(dwell.focus(row, now: 0.39))
        let early = dwell.progress(at: 0.44, reduceMotion: false)
        let later = dwell.progress(at: 0.54, reduceMotion: false)
        XCTAssertGreaterThan(early, 0)
        XCTAssertLessThan(early, later)
        XCTAssertLessThan(later, 1)
        XCTAssertEqual(dwell.progress(at: 0.60, reduceMotion: false), 1)
    }

    func testReplacingTheHighlightedRowOrHidingCancelsThePriorDwell() {
        var dwell = PopupDisclosure()
        let a = item("--format", "first list"), b = item("--format", "replaced by live results")
        _ = dwell.focus(a, now: 0)
        _ = dwell.focus(b, now: 0.35)
        XCTAssertEqual(dwell.progress(at: 0.6, reduceMotion: false), 0)
        XCTAssertEqual(dwell.progress(at: 1, reduceMotion: false), 1)
        _ = dwell.focus(nil, now: 1)
        XCTAssertEqual(dwell.progress(at: 2, reduceMotion: false), 0)
        _ = dwell.focus(b, now: 2)
        XCTAssertEqual(dwell.progress(at: 2.2, reduceMotion: true), 0)
        XCTAssertEqual(dwell.progress(at: 2.41, reduceMotion: true), 1)
    }

    @MainActor func testOnlyTheHighlightedRowGrowsAndRowsBelowFollowItsBottomEdge() throws {
        let rows = [item("--all", "All files"), item("--all --long", String(repeating: "file permissions and ownership; ", count: 8)), item("--tree", "Tree view")]
        for m in [ListMetrics.regular, .compact] {
            let list = ListView(frame: NSRect(x: 0, y: 0, width: 360, height: 100))
            list.setItems(rows, metrics: m)
            list.highlight(1, at: 360)
            let above = list.rowRect(0), middle = list.rowRect(1), below = list.rowRect(2)
            XCTAssertEqual(list.expandableItem, rows[1])
            for fraction: CGFloat in [0.25, 0.5, 1] {
                list.reveal(fraction)
                XCTAssertEqual(list.rowRect(0), above)
                XCTAssertEqual(list.rowRect(1).minY, middle.minY)
                XCTAssertGreaterThan(list.rowRect(1).height, middle.height)
                XCTAssertEqual(list.rowRect(2).minY, list.rowRect(1).maxY, accuracy: 0.001)
                XCTAssertEqual(list.rowRect(2).height, below.height)
                XCTAssertEqual(list.contentHeight, list.rowRect(2).maxY + m.inset, accuracy: 0.001)
            }
            for index in [2, -1] {
                list.highlight(index, at: 360)
                XCTAssertNil(list.expandableItem)
                XCTAssertEqual(list.rowRect(2), below)
                XCTAssertEqual(list.contentHeight, list.collapsedHeight)
            }
        }
    }

    func testAnchorGrowsDownWhenThereIsRoomAndKeepsOversizeFramesOnScreen() {
        let screen = NSRect(x: -800, y: -80, width: 800, height: 600)
        let roomy = PopupAnchor(x: -400, below: 380, above: 402, visible: screen)
        for p: CGFloat in [0, 0.3, 0.8, 1] {
            let frame = roomy.frame(width: 420, collapsed: 90, extra: 150, progress: p)
            XCTAssertEqual(frame.maxY, roomy.below, accuracy: 0.001)
            XCTAssertEqual(frame.height, 90 + p * 150, accuracy: 0.001)
            XCTAssertTrue(screen.contains(frame))
        }
        let low = PopupAnchor(x: -60, below: 40, above: 62, visible: screen)
        let start = low.frame(width: 420, collapsed: 90, extra: 1000, progress: 0)
        let end = low.frame(width: 420, collapsed: 90, extra: 1000, progress: 1)
        XCTAssertEqual(start.maxY, low.below)
        XCTAssertEqual(end.minY, low.above)
        XCTAssertEqual(end.maxY, screen.maxY)
        let mid = low.frame(width: 420, collapsed: 90, extra: 1000, progress: 0.5)
        XCTAssertEqual(mid.midY, (start.midY + end.midY) / 2, accuracy: 0.001)
        XCTAssertTrue(screen.contains(mid))
    }
}
