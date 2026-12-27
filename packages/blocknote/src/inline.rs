//! Inline content rendering shared by the Markdown serializer.

use serde_json::Value;

/// Characters that would otherwise be read as Markdown syntax.
const ESCAPED: [char; 6] = ['\\', '`', '*', '_', '[', ']'];

fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for character in text.chars() {
        // A newline inside a run is a hard break. Emitting it bare would
        // re-parse as a space, so the line join survives one round trip and
        // then collapses; the backslash form is what CommonMark reads back
        // as a break.
        if character == '\n' {
            out.push_str("\\\n");
            continue;
        }
        if ESCAPED.contains(&character) {
            out.push('\\');
        }
        out.push(character);
    }
    out
}

/// Styles Markdown can carry, outermost first when several open together.
///
/// `underline`, `textColor` and `backgroundColor` are dropped -- Markdown
/// has no equivalent, and smuggling them through as raw HTML would corrupt
/// the /docs renderer.
const STYLES: [(&str, &str); 3] =
    [("italic", "*"), ("bold", "**"), ("strike", "~~")];

/// Which of [`STYLES`] apply, by index.
type StyleSet = [bool; STYLES.len()];

/// One text run, before its delimiters are decided.
struct Run<'a> {
    text: &'a str,
    code: bool,
    styles: StyleSet,
}

impl<'a> Run<'a> {
    fn new(item: &'a Value) -> Self {
        let flag = |name: &str| {
            item.get("styles")
                .and_then(|styles| styles.get(name))
                .and_then(Value::as_bool)
                .unwrap_or(false)
        };
        let code = flag("code");
        Self {
            text: item.get("text").and_then(Value::as_str).unwrap_or(""),
            code,
            // The editor's code mark excludes every other mark.
            styles: STYLES.map(|(name, _)| !code && flag(name)),
        }
    }
}

/// A stretch of rendered text and the styles that enclose it.
struct Segment {
    rendered: String,
    styles: StyleSet,
    blank: bool,
}

/// Whether a delimiter next to a code span still opens or closes emphasis
/// with `outside` on its other side. Against a letter it would not.
fn allows_delimiter(outside: Option<char>) -> bool {
    outside.is_none_or(|character| {
        character.is_whitespace() || character.is_ascii_punctuation()
    })
}

/// The styles to keep open across the code span at `index`.
///
/// The document cannot say that a code span is bold: `**`a` b**` is stored
/// as a code run followed by a bold " b". Enclosing the span again gives
/// back what was written, and parses to the same document.
fn styles_around_code(
    runs: &[Run<'_>],
    index: usize,
    at_start: bool,
    at_end: bool,
) -> StyleSet {
    let previous = index.checked_sub(1).map(|index| &runs[index]);
    let next = runs.get(index + 1);
    // What lies beyond the span on a side: nothing, or a text run. A code
    // span, link or mention there leaves the span outside the emphasis.
    let open_before = match previous {
        Some(run) => {
            !run.code && allows_delimiter(run.text.chars().next_back())
        }
        None => at_start,
    };
    let open_after = match next {
        Some(run) => !run.code && allows_delimiter(run.text.chars().next()),
        None => at_end,
    };

    std::array::from_fn(|style| {
        // Whitespace alone never carries a delimiter.
        let styled = |run: &&Run<'_>| {
            run.styles[style] && !run.text.trim().is_empty()
        };
        match (previous.filter(styled), next.filter(styled)) {
            (Some(_), Some(_)) => true,
            (Some(run), None) => {
                open_after && run.text.ends_with(char::is_whitespace)
            }
            (None, Some(run)) => {
                open_before && run.text.starts_with(char::is_whitespace)
            }
            (None, None) => false,
        }
    })
}

/// Render consecutive text runs, sharing delimiters between neighbours.
///
/// Styling each run on its own produces delimiters that are not emphasis at
/// all, such as `** b**`, which the next import then escapes into literal
/// asterisks.
fn render_runs(runs: &[Run<'_>], at_start: bool, at_end: bool) -> String {
    let mut segments = Vec::new();
    for (index, run) in runs.iter().enumerate() {
        if run.code {
            segments.push(Segment {
                // A code span is literal: escaping inside it would show
                // the backslashes.
                rendered: format!("`{}`", run.text),
                styles: styles_around_code(runs, index, at_start, at_end),
                blank: false,
            });
            continue;
        }
        // Whitespace at the edges is split off, because a delimiter with
        // whitespace on its inner side is literal text.
        let rest = run.text.trim_start();
        let (leading, rest) =
            run.text.split_at(run.text.len() - rest.len());
        let (core, trailing) = rest.split_at(rest.trim_end().len());
        for (text, blank) in
            [(leading, true), (core, false), (trailing, true)]
        {
            if !text.is_empty() {
                segments.push(Segment {
                    rendered: escape(text),
                    styles: run.styles,
                    blank,
                });
            }
        }
    }

    // Whitespace keeps its style only when the text on both sides has it.
    let mut before = StyleSet::default();
    for index in 0..segments.len() {
        if segments[index].blank {
            let after = segments[index..]
                .iter()
                .find(|segment| !segment.blank)
                .map(|segment| segment.styles)
                .unwrap_or_default();
            let own = segments[index].styles;
            segments[index].styles = std::array::from_fn(|style| {
                own[style] && before[style] && after[style]
            });
        }
        before = segments[index].styles;
    }

    let mut out = String::new();
    let mut open: Vec<usize> = Vec::new();
    for (index, segment) in segments.iter().enumerate() {
        // Delimiters nest, so ending one style ends those inside it too.
        let kept = open
            .iter()
            .position(|style| !segment.styles[*style])
            .unwrap_or(open.len());
        for style in open.drain(kept..).rev() {
            out.push_str(STYLES[style].1);
        }

        let mut opening: Vec<usize> = (0..STYLES.len())
            .filter(|style| segment.styles[*style] && !open.contains(style))
            .collect();
        // The style that lasts longest goes outside; ties keep the order
        // of `STYLES`.
        opening.sort_by_key(|style| {
            std::cmp::Reverse(
                segments[index..]
                    .iter()
                    .take_while(|segment| segment.styles[*style])
                    .count(),
            )
        });
        for style in opening {
            out.push_str(STYLES[style].1);
            open.push(style);
        }
        out.push_str(&segment.rendered);
    }
    for style in open.into_iter().rev() {
        out.push_str(STYLES[style].1);
    }
    out
}

/// Render a block's `content` to Markdown.
///
/// Tolerates the shorthand where `content` is a bare string, and blocks such
/// as `divider` that carry no `content` key at all.
pub fn render_inline(content: Option<&Value>) -> String {
    let Some(content) = content else {
        return String::new();
    };
    if let Some(text) = content.as_str() {
        return escape(text);
    }
    let Some(items) = content.as_array() else {
        // `table` and other structured contents are handled by the caller;
        // anything else contributes no inline text.
        return String::new();
    };

    let is_text = |item: &Value| {
        item.get("type").and_then(Value::as_str) == Some("text")
    };
    let mut out = String::new();
    let mut index = 0;
    while index < items.len() {
        let item = &items[index];
        if is_text(item) {
            let start = index;
            while index < items.len() && is_text(&items[index]) {
                index += 1;
            }
            let runs: Vec<Run<'_>> = items[start..index]
                .iter()
                .map(Run::new)
                .filter(|run| !run.text.is_empty())
                .collect();
            out.push_str(&render_runs(
                &runs,
                start == 0,
                index == items.len(),
            ));
            continue;
        }
        index += 1;
        match item.get("type").and_then(Value::as_str) {
            Some("userMention") => {
                if let Some(name) = item["props"]["name"].as_str() {
                    out.push('@');
                    out.push_str(&escape(name));
                }
            }
            Some("link") => {
                let label = render_inline(item.get("content"));
                let href =
                    item.get("href").and_then(Value::as_str).unwrap_or("");
                out.push_str(&format!("[{label}]({href})"));
            }
            // An inline type from a newer editor: keep its text rather than
            // dropping it.
            _ => out.push_str(&render_inline(item.get("content"))),
        }
    }
    out
}

/// Where a document walk deposits the text it finds.
///
/// The walk is shared by [`plain_text`], which keeps everything, and
/// [`plain_text_preview`], which stops once it has enough -- so a listing
/// that shows one line of a book-length body never walks the whole book.
trait TextSink {
    fn push(&mut self, text: &str);
    /// A block boundary. Sinks that collapse whitespace treat it as one.
    fn break_block(&mut self);
    /// Whether further text would be discarded, letting the walk stop.
    fn is_full(&self) -> bool {
        false
    }
}

/// Keeps every character, with blocks separated by newlines.
struct FullText(String);

impl TextSink for FullText {
    fn push(&mut self, text: &str) {
        self.0.push_str(text);
    }

    fn break_block(&mut self) {
        self.0.push('\n');
    }
}

/// The document's text with no Markdown syntax.
///
/// Used where the value has to be a plain string -- search text and the
/// legacy emptiness check -- so that raw JSON keys never leak into either.
pub fn plain_text(document: &Value) -> String {
    let mut sink = FullText(String::new());
    collect_blocks(super::blocks_of(document), &mut sink);
    sink.0.trim().to_string()
}

/// A capped, whitespace-collapsed rendering of a document's text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextPreview {
    /// The leading text, at most the requested number of characters.
    pub text: String,
    /// Whether the document holds more text than `text` shows.
    pub truncated: bool,
}

/// The document's leading text, capped at `limit` characters.
///
/// Runs of whitespace -- including the block boundaries that
/// [`plain_text`] renders as newlines -- collapse to a single space, so the
/// result is a one-line summary fit for a table cell or a list response.
///
/// The walk stops one character past `limit`, which is what makes
/// `truncated` exact: the cap is reached only by a character that did not
/// fit, never by a document that happens to end there.
pub fn plain_text_preview(document: &Value, limit: usize) -> TextPreview {
    let mut sink = PreviewText::new(limit);
    collect_blocks(super::blocks_of(document), &mut sink);
    sink.finish()
}

/// Collapses whitespace and stops one character past the cap.
struct PreviewText {
    out: String,
    /// Counted in characters, because `limit` is a character count and
    /// `out.len()` would cap a Japanese document three times too early.
    chars: usize,
    limit: usize,
    /// Whitespace is held back rather than written, which drops it at both
    /// ends of the preview and collapses every run in between.
    pending_space: bool,
}

impl PreviewText {
    fn new(limit: usize) -> Self {
        Self {
            out: String::new(),
            chars: 0,
            limit,
            pending_space: false,
        }
    }

    fn push_char(&mut self, character: char) {
        self.out.push(character);
        self.chars += 1;
    }

    fn finish(self) -> TextPreview {
        if self.chars > self.limit {
            let text: String = self.out.chars().take(self.limit).collect();
            return TextPreview {
                text: text.trim_end().to_string(),
                truncated: true,
            };
        }
        TextPreview {
            text: self.out,
            truncated: false,
        }
    }
}

impl TextSink for PreviewText {
    fn push(&mut self, text: &str) {
        for character in text.chars() {
            if character.is_whitespace() {
                // Leading whitespace is dropped: nothing to separate yet.
                if self.chars > 0 {
                    self.pending_space = true;
                }
                continue;
            }
            if self.is_full() {
                return;
            }
            if self.pending_space {
                self.pending_space = false;
                self.push_char(' ');
                if self.is_full() {
                    return;
                }
            }
            self.push_char(character);
        }
    }

    fn break_block(&mut self) {
        if self.chars > 0 {
            self.pending_space = true;
        }
    }

    fn is_full(&self) -> bool {
        self.chars > self.limit
    }
}

fn collect_blocks<S: TextSink>(blocks: &[Value], sink: &mut S) {
    for block in blocks {
        if sink.is_full() {
            return;
        }
        // htmlPreview keeps its document in props, not content; without
        // this a body holding only a preview would read as empty and be
        // treated as a cleared value.
        if block.get("type").and_then(Value::as_str) == Some("htmlPreview")
            && let Some(source) = block
                .get("props")
                .and_then(|props| props.get("source"))
                .and_then(Value::as_str)
        {
            sink.push(source);
        }
        collect_inline_text(block.get("content"), sink);
        sink.break_block();
        if let Some(children) =
            block.get("children").and_then(Value::as_array)
        {
            collect_blocks(children, sink);
        }
    }
}

fn collect_inline_text<S: TextSink>(content: Option<&Value>, sink: &mut S) {
    let Some(content) = content else { return };
    if sink.is_full() {
        return;
    }
    if let Some(text) = content.as_str() {
        sink.push(text);
        return;
    }
    if let Some(items) = content.as_array() {
        for item in items {
            if sink.is_full() {
                return;
            }
            if item["type"] == "userMention"
                && let Some(name) = item["props"]["name"].as_str()
            {
                sink.push("@");
                sink.push(name);
            }
            if let Some(text) = item.get("text").and_then(Value::as_str) {
                sink.push(text);
            }
            collect_inline_text(item.get("content"), sink);
        }
        return;
    }
    // A wrapper such as `tableCell`, which holds its runs under `content`.
    if content.get("content").is_some() {
        collect_inline_text(content.get("content"), sink);
        return;
    }
    // `tableContent` and friends: walk whatever arrays it holds.
    if let Some(rows) = content.get("rows").and_then(Value::as_array) {
        for row in rows {
            if let Some(cells) = row.get("cells").and_then(Value::as_array)
            {
                for cell in cells {
                    if sink.is_full() {
                        return;
                    }
                    collect_inline_text(Some(cell), sink);
                    sink.push(" ");
                }
            }
        }
    }
}

#[cfg(test)]
mod preview_tests {
    use super::*;
    use serde_json::json;

    fn paragraph(text: &str) -> Value {
        json!({
            "type": "paragraph",
            "content": [{ "type": "text", "text": text }],
        })
    }

    #[test]
    fn a_short_document_is_returned_whole_and_untruncated() {
        let document = json!([paragraph("Hello")]);

        let preview = plain_text_preview(&document, 100);

        assert_eq!(
            preview,
            TextPreview {
                text: "Hello".to_string(),
                truncated: false,
            }
        );
    }

    #[test]
    fn block_boundaries_collapse_into_single_spaces() {
        let document =
            json!([paragraph("one"), paragraph(""), paragraph("two")]);

        let preview = plain_text_preview(&document, 100);

        assert_eq!(preview.text, "one two");
        assert!(!preview.truncated);
    }

    #[test]
    fn a_document_ending_exactly_at_the_limit_is_not_truncated() {
        let document = json!([paragraph("12345")]);

        let preview = plain_text_preview(&document, 5);

        assert_eq!(preview.text, "12345");
        assert!(
            !preview.truncated,
            "the cap was reached by the document ending, not by a dropped character"
        );
    }

    #[test]
    fn one_character_past_the_limit_truncates() {
        let document = json!([paragraph("123456")]);

        let preview = plain_text_preview(&document, 5);

        assert_eq!(preview.text, "12345");
        assert!(preview.truncated);
    }

    #[test]
    fn trailing_whitespace_alone_does_not_truncate() {
        let document = json!([paragraph("12345"), paragraph("")]);

        let preview = plain_text_preview(&document, 5);

        assert_eq!(preview.text, "12345");
        assert!(!preview.truncated);
    }

    #[test]
    fn the_cap_counts_characters_not_bytes() {
        let document = json!([paragraph("あいうえお")]);

        let preview = plain_text_preview(&document, 5);

        assert_eq!(preview.text, "あいうえお");
        assert!(!preview.truncated);
    }

    #[test]
    fn a_preview_cut_mid_space_keeps_no_trailing_space() {
        let document = json!([paragraph("ab cd")]);

        let preview = plain_text_preview(&document, 3);

        assert_eq!(preview.text, "ab");
        assert!(preview.truncated);
    }

    #[test]
    fn a_zero_limit_yields_nothing_but_still_reports_the_body() {
        let document = json!([paragraph("Hello")]);

        let preview = plain_text_preview(&document, 0);

        assert_eq!(preview.text, "");
        assert!(preview.truncated);
    }

    #[test]
    fn an_empty_document_is_not_truncated() {
        let document = json!([]);

        let preview = plain_text_preview(&document, 10);

        assert_eq!(preview.text, "");
        assert!(!preview.truncated);
    }

    #[test]
    fn nested_children_contribute_to_the_preview() {
        let document = json!([{
            "type": "bulletListItem",
            "content": [{ "type": "text", "text": "parent" }],
            "children": [paragraph("child")],
        }]);

        let preview = plain_text_preview(&document, 100);

        assert_eq!(preview.text, "parent child");
    }

    #[test]
    fn the_walk_stops_early_on_a_long_document() {
        // A body far larger than the cap: the assertion is on the result,
        // but the point of the test is that `is_full` ends the walk.
        let blocks: Vec<Value> =
            (0..5_000).map(|_| paragraph("filler text")).collect();
        let document = Value::Array(blocks);

        let preview = plain_text_preview(&document, 20);

        assert_eq!(preview.text.chars().count(), 20);
        assert!(preview.truncated);
    }

    #[test]
    fn plain_text_still_keeps_the_whole_document() {
        let document = json!([paragraph("one"), paragraph("two")]);

        assert_eq!(plain_text(&document), "one\ntwo");
    }
}
