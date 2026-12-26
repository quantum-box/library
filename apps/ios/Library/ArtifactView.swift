import LibraryKit
import SwiftUI
import WebKit

/// An HTML document drawn as written, with its own styles and scripts.
///
/// It is somebody else's program, so it gets a web view of its own: no way to
/// call the app, no origin, and nothing kept once it closes.
struct ArtifactView: UIViewRepresentable {
    let source: String
    var shown: () -> Void = {}
    let openPage: (PageAddress) -> Void

    func makeCoordinator() -> Navigator { Navigator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.allowsInlineMediaPlayback = true
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        // What a page without a background of its own is written for.
        view.backgroundColor = .white
        view.scrollView.backgroundColor = .white
        #if DEBUG
        view.isInspectable = true
        #endif
        view.loadHTMLString(Artifact.fitted(source), baseURL: nil)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    @MainActor
    final class Navigator: NSObject, WKNavigationDelegate {
        private let artifact: ArtifactView
        init(_ artifact: ArtifactView) { self.artifact = artifact }

        /// The page itself never leaves: a tapped link opens elsewhere.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            // A link for a new window has no target frame.
            guard action.targetFrame?.isMainFrame ?? true, let url = action.request.url else { return .allow }
            // The document, and links within it.
            if url.scheme == "about" { return .allow }
            if action.navigationType == .linkActivated { url.follow(openPage: artifact.openPage) }
            return .cancel
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { artifact.shown() }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            webView.loadHTMLString(Artifact.fitted(artifact.source), baseURL: nil)
        }
    }
}

extension URL {
    /// Opens another document in the app, any other address outside it.
    @MainActor
    func follow(openPage: (PageAddress) -> Void) {
        if let page = PageAddress(self) {
            openPage(page)
        } else if ["http", "https", "mailto"].contains(scheme) {
            UIApplication.shared.open(self)
        }
    }
}

/// An HTML property that is not the document's body.
struct ArtifactSheet: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    let source: String
    let openPage: (PageAddress) -> Void

    var body: some View {
        NavigationStack {
            ArtifactView(source: source) { page in
                dismiss()
                openPage(page)
            }
            .ignoresSafeArea(.container, edges: .bottom)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } } }
        }
    }
}

/// The properties of a document whose page has no room for them.
struct PropertyList: View {
    @Environment(\.dismiss) private var dismiss
    let editor: EditorModel

    var body: some View {
        NavigationStack {
            List(editor.properties) { property in
                Button { editor.open(property: property.id) } label: {
                    LabeledContent(property.name) {
                        Text(property.rowText.isEmpty ? "未入力" : property.rowText).lineLimit(3)
                    }
                }
                .foregroundStyle(.primary)
                .disabled(!property.opens)
            }
            .navigationTitle("プロパティ")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完了") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .editsProperties(of: editor)
    }
}

extension RecordProperty {
    /// The markup of an HTML property, nil when it holds none.
    var markup: String? {
        guard kind == .html, case .text(let text) = value, Artifact.isMarkup(text) else { return nil }
        return text
    }
    var opens: Bool { editable || markup != nil }
    var rowText: String { markup == nil ? summary : "HTML を表示" }
}

extension View {
    /// Opens the editor of the property the user picked.
    func editsProperties(of editor: EditorModel) -> some View {
        sheet(item: Bindable(editor).editing) { property in
            if let markup = property.markup {
                ArtifactSheet(title: property.name, source: markup, openPage: editor.openPage)
            } else if property.kind == .relation {
                RelationPicker(org: editor.org, property: property, save: editor.set, open: editor.openPage)
            } else {
                PropertyEditor(property: property, upload: editor.store) { editor.set($0) }
            }
        }
    }
}
