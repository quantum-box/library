import Foundation

/// `get_data` returns a record as markdown with YAML front matter. The editor
/// takes the body from the record's property, so this only separates the two.
public enum Markdown {
    // MARK: Front matter

    /// The front matter's inner lines (without the `---` fences), and the body.
    public static func splitFrontmatter(_ source: String) -> (frontmatter: String?, body: String) {
        guard source.hasPrefix("---\n") else { return (nil, source) }
        let rest = source.dropFirst(4)
        let inner: Substring
        var body: Substring
        if rest.hasPrefix("---") {
            inner = ""
            body = rest.dropFirst(3)
        } else if let end = rest.range(of: "\n---") {
            inner = rest[..<end.lowerBound]
            body = rest[end.upperBound...]
        } else {
            return (nil, source)
        }
        body = body.drop { $0 == "-" }
        if body.first == "\n" { body = body.dropFirst() }
        return (String(inner), String(body))
    }

    public static func title(in frontmatter: String) -> String? {
        for line in lines(frontmatter) where line.hasPrefix("title:") {
            let raw = line.dropFirst("title:".count).trimmingCharacters(in: .whitespaces)
            let value: String
            if raw.hasPrefix("\""),
               let decoded = try? JSONDecoder().decode(String.self, from: Data(raw.utf8)) {
                value = decoded
            } else {
                value = raw.trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            }
            return value.isEmpty ? nil : value
        }
        return nil
    }

    /// Lines as Rust's `str::lines` gives them: no trailing empty line, no `\r`.
    static func lines(_ text: String) -> [String] {
        var parts = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        if parts.last == "" { parts.removeLast() }
        return parts.map { $0.hasSuffix("\r") ? String($0.dropLast()) : $0 }
    }
}
