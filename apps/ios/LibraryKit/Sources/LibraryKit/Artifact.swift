import Foundation

/// A whole HTML document kept in a record, shown as its author wrote it.
public enum Artifact {
    /// Whether an HTML property holds markup, and not the Markdown the web
    /// client once wrote there. Nothing yet counts as markup to come.
    public static func isMarkup(_ value: String) -> Bool {
        value.drop(while: \.isWhitespace).first.map { $0 == "<" } ?? true
    }

    private static let viewport = #"<meta name="viewport" content="width=device-width, initial-scale=1">"#
    private static let floor = "<style>img,svg,video,canvas,iframe{max-width:100%;height:auto}"
        + "pre{max-width:100%;overflow-x:auto}table{max-width:100%}</style>"

    /// Keeps a document written for a desktop window within a phone's width.
    /// The rules go first, so the author's own win. The web client does the
    /// same in `src/lib/html/artifactDocument.ts`.
    public static func fitted(_ source: String) -> String {
        let hasViewport = source.contains(#/<meta\b[^>]*\bname\s*=\s*["']?\s*viewport\b/#.ignoresCase())
        let added = (hasViewport ? "" : viewport) + floor
        var page = source
        if let head = source.firstRange(of: #/<head\b[^>]*>/#.ignoresCase()) {
            page.insert(contentsOf: added, at: head.upperBound)
        } else if let html = source.firstRange(of: #/<html\b[^>]*>/#.ignoresCase()) {
            page.insert(contentsOf: "<head>\(added)</head>", at: html.upperBound)
        } else {
            // A doctype has to stay first, or the page is laid out by old rules.
            let doctype = source.prefixMatch(of: #/\s*<!doctype[^>]*>/#.ignoresCase())
            page.insert(contentsOf: added, at: doctype?.range.upperBound ?? source.startIndex)
        }
        return page
    }
}
