import SwiftUI
import UIKit
import WebKit

/// The BlockNote editor page (built from `apps/client/mobile-editor`), the
/// same block editor and schema as the web client.
struct BlockWebView: UIViewRepresentable {
    let editor: EditorModel

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(context.coordinator, name: "library")
        let view = EditorWebView(frame: .zero, configuration: configuration)
        if editor.editable { view.formatBar = Self.formatBar(editor) }
        if editor.editable { view.installBlockPress() }
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        view.backgroundColor = .systemBackground
        view.scrollView.keyboardDismissMode = .interactive
        #if DEBUG
        view.isInspectable = true
        #endif
        context.coordinator.view = view
        editor.run = { [weak view] command, argument in
            view?.callAsyncJavaScript(
                "window.libraryEditor.command(name, argument ?? undefined)",
                arguments: ["name": command, "argument": argument as Any? ?? NSNull()],
                in: nil, in: .page)
        }
        editor.showProperties = { [weak view] rows in
            view?.callAsyncJavaScript(
                "window.libraryEditor.properties(rows)", arguments: ["rows": rows], in: nil, in: .page)
        }
        if let page = Bundle.main.url(forResource: "editor", withExtension: "html") {
            view.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "library")
    }

    /// The format bar, hosted as the keyboard's accessory so it stays on top
    /// of the keyboard.
    private static func formatBar(_ editor: EditorModel) -> UIView {
        let bar = UIInputView(frame: CGRect(x: 0, y: 0, width: 0, height: 48), inputViewStyle: .keyboard)
        let host = UIHostingController(rootView: FormatBar(editor: editor))
        host.safeAreaRegions = []
        host.view.backgroundColor = .clear
        host.view.frame = bar.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        bar.addSubview(host.view)
        // The bar owns the hosting controller for as long as it is on screen.
        objc_setAssociatedObject(bar, &hostKey, host, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        return bar
    }

    func makeCoordinator() -> Coordinator { Coordinator(editor: editor) }

    @MainActor
    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        let editor: EditorModel
        weak var view: WKWebView?

        init(editor: EditorModel) { self.editor = editor }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let message = message.body as? [String: Any], let type = message["type"] as? String else { return }
            switch type {
            case "ready":
                (view as? EditorWebView)?.installFormatBar()
                view?.callAsyncJavaScript(
                    "window.libraryEditor.load(payload)",
                    arguments: ["payload": [
                        "title": editor.title,
                        "body": editor.body,
                        "format": editor.document.format.rawValue,
                        "editable": editor.editable,
                        "properties": editor.pageProperties,
                    ] as [String: Any]],
                    in: nil, in: .page)
            case "context":
                editor.mode = (message["mode"] as? String).flatMap(EditorModel.Mode.init) ?? .text
                editor.styles = Set(message["styles"] as? [String] ?? [])
                editor.selectedLink = message["link"] as? String ?? ""
            case "property":
                if let id = message["id"] as? String { editor.open(property: id) }
            case "sheet":
                editor.sheet = PageSheet(message)
            case "touch":
                (view as? EditorWebView)?.touchesControl = message["control"] as? Bool ?? false
            case "tick":
                (view as? EditorWebView)?.dropMoved()
            case "change":
                if let title = message["title"] as? String, let body = message["body"] as? String {
                    editor.update(title: title, body: body)
                }
            default:
                break
            }
        }

        /// Only the editor page loads here; a tapped link opens in Safari.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard action.targetFrame?.isMainFrame == true, let url = action.request.url, !url.isFileURL else {
                return .allow
            }
            if ["http", "https", "mailto"].contains(url.scheme) {
                await UIApplication.shared.open(url)
            }
            return .cancel
        }
    }
}

private nonisolated(unsafe) var hostKey = 0

/// Holding a block lifts it. The hold is recognized here and not in the page,
/// because only the app can call off the system's own hold (text selection,
/// link previews) for the same finger. The page decides what was held and
/// draws the drag; see `BlockPress.tsx`.
extension EditorWebView: UIGestureRecognizerDelegate {
    func installBlockPress() {
        allowsLinkPreview = false
        // Shorter than the system's half second, so this one wins.
        let press = UILongPressGestureRecognizer(target: self, action: #selector(blockPressed))
        press.minimumPressDuration = 0.35
        press.delegate = self
        addGestureRecognizer(press)
    }

    override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool { !touchesControl }

    func gestureRecognizer(
        _ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool { true }

    @objc private func blockPressed(_ press: UILongPressGestureRecognizer) {
        switch press.state {
        case .began:
            let point = press.location(in: scrollView)
            pressing = true
            dropSystemTouches()
            Task {
                let lifted = try? await callAsyncJavaScript(
                    "return window.libraryEditor.press('begin', x, y)",
                    arguments: ["x": point.x, "y": point.y], in: nil, contentWorld: .page) as? Bool
                guard lifted == true, pressing else { return }
                lift(press)
            }
        case .changed:
            if held != nil { send("move", press) }
        case .ended:
            finish("end", press)
        case .cancelled, .failed:
            finish("cancel", press)
        default:
            break
        }
    }

    /// Turning a recognizer off makes it forget the finger it follows. Done
    /// before asking the page, so text selection cannot start meanwhile and
    /// letting go is not a tap.
    private func dropSystemTouches() {
        for view in scrollView.subviews {
            for recognizer in view.gestureRecognizers ?? [] where recognizer.isEnabled {
                recognizer.isEnabled = false
                recognizer.isEnabled = true
            }
        }
    }

    private func lift(_ press: UILongPressGestureRecognizer) {
        held = press
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        scrollView.panGestureRecognizer.isEnabled = false
        let link = CADisplayLink(target: self, selector: #selector(scrollAtEdges))
        link.add(to: .main, forMode: .common)
        edgeScroll = link
    }

    private func finish(_ phase: String, _ press: UILongPressGestureRecognizer) {
        pressing = false
        held = nil
        edgeScroll?.invalidate()
        edgeScroll = nil
        scrollView.panGestureRecognizer.isEnabled = true
        send(phase, press)
    }

    private func send(_ phase: String, _ press: UILongPressGestureRecognizer) {
        let point = press.location(in: scrollView)
        callAsyncJavaScript(
            "window.libraryEditor.press(phase, x, y)",
            arguments: ["phase": phase, "x": point.x, "y": point.y], in: nil, in: .page)
    }

    /// Scrolls while the finger rests near the top or the keyboard.
    @objc private func scrollAtEdges() {
        guard let held else { return }
        let y = held.location(in: self).y
        let top = safeAreaInsets.top + 60
        let bottom = min(bounds.height - safeAreaInsets.bottom, keyboardLayoutGuide.layoutFrame.minY) - 60
        let speed = y < top ? max(-14, (y - top) / 5) : y > bottom ? min(14, (y - bottom) / 5) : 0
        guard speed != 0 else { return }
        let inset = scrollView.adjustedContentInset
        let limit = max(-inset.top, scrollView.contentSize.height - scrollView.bounds.height + inset.bottom)
        let next = min(max(scrollView.contentOffset.y + speed, -inset.top), limit)
        guard next != scrollView.contentOffset.y else { return }
        scrollView.contentOffset.y = next
        send("move", held)
    }

    /// The drop line moved to another gap.
    func dropMoved() { UISelectionFeedbackGenerator().selectionChanged() }
}

/// A web view whose keyboard accessory is the app's format bar.
///
/// WebKit's text input lives in a private child view that shows its own
/// previous/next/done bar, and `WKWebView` has no way to replace it. So that
/// child is given a subclass answering `inputAccessoryView` with our bar. If
/// WebKit changes its view tree, the system bar simply stays.
final class EditorWebView: WKWebView {
    var formatBar: UIView?
    /// The finger is down on a hold; `held` once the page lifted a block for it.
    fileprivate var pressing = false
    /// The finger went down on something with a hold or drag of its own.
    fileprivate var touchesControl = false
    fileprivate var held: UILongPressGestureRecognizer?
    fileprivate var edgeScroll: CADisplayLink?

    func installFormatBar() {
        guard formatBar != nil,
              let content = scrollView.subviews.first(where: {
                  String(describing: type(of: $0)).hasPrefix("WKContent")
              })
        else { return }
        let base: AnyClass = type(of: content)
        let name = "LibraryFormatBarContentView"
        if NSStringFromClass(base) == name { return }
        var subclass: AnyClass? = NSClassFromString(name)
        if subclass == nil, let created = objc_allocateClassPair(base, name, 0) {
            let accessory: @convention(block) (UIView) -> UIView? = { content in
                MainActor.assumeIsolated { (content.superview?.superview as? EditorWebView)?.formatBar }
            }
            class_addMethod(
                created, #selector(getter: UIResponder.inputAccessoryView),
                imp_implementationWithBlock(accessory), "@@:")
            objc_registerClassPair(created)
            subclass = created
        }
        if let subclass { object_setClass(content, subclass) }
    }
}
