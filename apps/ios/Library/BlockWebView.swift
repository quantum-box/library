import LibraryKit
import SwiftUI
import UIKit
import WebKit

/// The BlockNote editor page (built from `apps/client/mobile-editor`), the
/// same block editor and schema as the web client.
struct BlockWebView: UIViewRepresentable {
    let editor: EditorModel

    func makeUIView(context: Context) -> EditorWebView {
        let view = EditorWebView.take()
        if editor.editable {
            view.formatBar = Self.formatBar(editor)
            view.installBlockPress()
        }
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
        editor.showTitle = { [weak view] title in
            view?.callAsyncJavaScript(
                "window.libraryEditor.title(title)", arguments: ["title": title], in: nil, in: .page)
        }
        editor.page = { [weak view] call in await view?.page.call(call.rawValue) }
        view.page.editor = editor
        return view
    }

    func updateUIView(_ view: EditorWebView, context: Context) {}

    static func dismantleUIView(_ view: EditorWebView, coordinator: ()) {
        // The page may still hold the last words typed: it leaves the room only
        // once they are saved, and keeps the view and its model until then.
        inBackground {
            await view.page.call("close", within: .seconds(15))
            view.configuration.userContentController.removeAllScriptMessageHandlers()
        }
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
}

/// Talks with the page in one web view, for the document open in it.
@MainActor
final class EditorPage: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    weak var view: EditorWebView?
    var editor: EditorModel? { didSet { open() } }
    private var ready = false

    /// Hands the document over once the page runs and is on screen, where
    /// it can tell light from dark.
    func open() {
        guard ready, let editor, let view, view.window != nil, !editor.shown else { return }
        view.installFormatBar()
        editor.pageRestarted()
        view.callAsyncJavaScript(
            "window.libraryEditor.load(payload)",
            arguments: ["payload": [
                "title": editor.title,
                "body": editor.body,
                "savedBody": editor.savedBody,
                "live": Self.live(editor.access),
                "format": editor.document.format.rawValue,
                "editable": editor.editable,
                "properties": editor.pageProperties,
            ] as [String: Any]],
            in: nil, in: .page)
    }

    private static func live(_ access: LiveAccess?) -> Any {
        guard let access else { return NSNull() }
        let target = access.target
        return [
            "org": target.org, "repo": target.repo, "dataId": target.id, "propertyId": target.property.id,
            "baseUrl": target.base.absoluteString, "user": access.user,
        ]
    }

    /// Runs one of the page's steps, not waiting for a page that stopped answering.
    func call(_ step: String, within limit: Duration = .seconds(5)) async {
        guard ready, let view else { return }
        let deadline = ContinuousClock.now + limit
        var done = false
        Task {
            _ = try? await view.callAsyncJavaScript(
                "await window.libraryEditor[step]()", arguments: ["step": step], in: nil, contentWorld: .page)
            done = true
        }
        while !done, ContinuousClock.now < deadline { try? await Task.sleep(for: .milliseconds(30)) }
    }

    /// What the page asks for and waits on.
    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage
    ) async -> (Any?, String?) {
        // HTML inside a document runs its own scripts, in a frame.
        guard message.frameInfo.isMainFrame, let editor, let message = message.body as? [String: Any]
        else { return (nil, "closed") }
        let body = message["body"] as? String ?? ""
        do {
            switch message["type"] as? String {
            case "commitBody": return (await editor.commitBody(body), nil)
            case "session": return (try await editor.access?.openSession(), nil)
            case "checkpoint":
                try await editor.access?.checkpoint(body, version: message["version"] as? String ?? "")
                return (true, nil)
            default: return (nil, "unknown")
            }
        } catch {
            return (nil, error.localizedDescription)
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let message = message.body as? [String: Any],
              let type = message["type"] as? String else { return }
        if type == "ready" {
            ready = true
            open()
        }
        guard let editor else { return }
        switch type {
        case "opened":
            editor.shown = true
        case "context":
            editor.mode = (message["mode"] as? String).flatMap(EditorModel.Mode.init) ?? .text
            editor.styles = Set(message["styles"] as? [String] ?? [])
            editor.selectedLink = message["link"] as? String ?? ""
        case "open":
            if let href = message["href"] as? String, let url = URL(string: href, relativeTo: URL(filePath: "/")) {
                follow(url.absoluteURL)
            }
        case "property":
            if let id = message["id"] as? String { editor.open(property: id) }
        case "sheet":
            editor.sheet = PageSheet(message)
        case "touch":
            view?.touchesControl = message["control"] as? Bool ?? false
        case "tick":
            view?.dropMoved()
        case "change":
            if let body = message["body"] as? String {
                editor.update(title: message["title"] as? String ?? editor.title, body: body, mine: message["mine"] as? Bool ?? true)
            }
        case "live":
            if let report = LiveReport(message) { editor.liveChanged(report) }
        default:
            break
        }
    }

    /// The system ends the page's process when memory runs low. The edits
    /// live in the model, so the page is loaded again from there.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ready = false
        editor?.shown = false
        webView.reload()
    }

    /// Only the editor page loads here. A link to another document opens
    /// in the app, any other in Safari.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        // A link for a new window has no target frame.
        guard let url = action.request.url else { return .allow }
        guard action.targetFrame?.isMainFrame ?? true else {
            // HTML in a frame stays; the links in it open elsewhere.
            guard action.navigationType == .linkActivated, url.scheme != "about" else { return .allow }
            follow(url)
            return .cancel
        }
        if url == EditorFiles.page { return .allow }
        // A link without a host is to a page of the web client.
        follow(url.scheme == EditorFiles.scheme ? URL(filePath: url.path()) : url)
        return .cancel
    }

    private func follow(_ url: URL) {
        url.follow { editor?.openPage($0) }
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
    let page = EditorPage()

    /// The next view to show. The page takes seconds to start, so one waits
    /// with it already running.
    private static var spare: EditorWebView?

    static func warmUp() {
        if spare == nil { spare = EditorWebView() }
    }

    static func take() -> EditorWebView {
        defer {
            spare = nil
            // After this document had its turn to load.
            Task {
                try? await Task.sleep(for: .seconds(3))
                warmUp()
            }
        }
        return spare ?? EditorWebView()
    }

    private init() {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(page, name: "library")
        configuration.userContentController.addScriptMessageHandler(page, contentWorld: .page, name: "libraryAsk")
        configuration.setURLSchemeHandler(EditorFiles(), forURLScheme: EditorFiles.scheme)
        super.init(frame: .zero, configuration: configuration)
        page.view = self
        navigationDelegate = page
        isOpaque = false
        backgroundColor = .systemBackground
        scrollView.keyboardDismissMode = .interactive
        #if DEBUG
        isInspectable = true
        #endif
        load(URLRequest(url: EditorFiles.page))
    }

    required init?(coder: NSCoder) { nil }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        page.open()
    }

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
