//! Turns a record's markdown (from the MCP `get_data` tool) into blocks the reader lays out with native text.
//!
//! Only the block shapes the export produces are recognised; inline markup is
//! reduced to plain text with bold spans kept.

#[derive(Clone, Debug, PartialEq)]
pub struct Span {
    pub text: String,
    pub bold: bool,
    pub code: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Block {
    Heading(u8, Vec<Span>),
    Paragraph(Vec<Span>),
    Bullet(u8, Vec<Span>),
    Numbered(String, Vec<Span>),
    Task(bool, Vec<Span>),
    Quote(Vec<Span>),
    Code(String),
    Rule,
}

/// The document's `title:` from its frontmatter, and the body after it.
pub fn split_frontmatter(source: &str) -> (Option<String>, &str) {
    let Some(rest) = source.strip_prefix("---\n") else {
        return (None, source);
    };
    let Some(end) = rest.find("\n---") else {
        return (None, source);
    };
    let title = rest[..end].lines().find_map(|line| {
        let value = line.strip_prefix("title:")?.trim();
        let value = value.trim_matches('"').trim_matches('\'');
        (!value.is_empty()).then(|| value.to_string())
    });
    let body = rest[end + 4..]
        .trim_start_matches(|c| c == '-')
        .trim_start_matches('\n');
    (title, body)
}

pub fn parse(body: &str) -> Vec<Block> {
    let mut blocks = Vec::new();
    let mut paragraph: Vec<&str> = Vec::new();
    let mut lines = body.lines();

    let flush = |paragraph: &mut Vec<&str>, blocks: &mut Vec<Block>| {
        if !paragraph.is_empty() {
            blocks.push(Block::Paragraph(inline(&paragraph.join(" "))));
            paragraph.clear();
        }
    };

    while let Some(line) = lines.next() {
        let trimmed = line.trim_start();
        let indent = (line.len() - trimmed.len()) / 2;

        if trimmed.starts_with("```") {
            flush(&mut paragraph, &mut blocks);
            let code: Vec<&str> = lines
                .by_ref()
                .take_while(|l| !l.trim_start().starts_with("```"))
                .collect();
            blocks.push(Block::Code(code.join("\n")));
        } else if trimmed.is_empty() {
            flush(&mut paragraph, &mut blocks);
        } else if let Some((level, text)) = heading(trimmed) {
            flush(&mut paragraph, &mut blocks);
            blocks.push(Block::Heading(level, inline(text)));
        } else if matches!(trimmed, "---" | "***" | "___") {
            flush(&mut paragraph, &mut blocks);
            blocks.push(Block::Rule);
        } else if let Some(text) =
            trimmed.strip_prefix("> ").or(trimmed.strip_prefix(">"))
        {
            flush(&mut paragraph, &mut blocks);
            blocks.push(Block::Quote(inline(text)));
        } else if let Some((done, text)) = task(trimmed) {
            flush(&mut paragraph, &mut blocks);
            blocks.push(Block::Task(done, inline(text)));
        } else if let Some(text) = ["- ", "* ", "+ "]
            .iter()
            .find_map(|m| trimmed.strip_prefix(m))
        {
            flush(&mut paragraph, &mut blocks);
            blocks.push(Block::Bullet(indent.min(3) as u8, inline(text)));
        } else if let Some((number, text)) = numbered(trimmed) {
            flush(&mut paragraph, &mut blocks);
            blocks.push(Block::Numbered(number.to_string(), inline(text)));
        } else {
            paragraph.push(trimmed);
        }
    }
    flush(&mut paragraph, &mut blocks);
    blocks
}

fn heading(line: &str) -> Option<(u8, &str)> {
    let level = line.bytes().take_while(|b| *b == b'#').count();
    let text = line[level..].strip_prefix(' ')?;
    (1..=6)
        .contains(&level)
        .then_some((level as u8, text.trim()))
}

fn task(line: &str) -> Option<(bool, &str)> {
    let rest = line.strip_prefix("- [").or(line.strip_prefix("* ["))?;
    let (mark, text) = rest.split_once("] ")?;
    match mark {
        " " => Some((false, text)),
        "x" | "X" => Some((true, text)),
        _ => None,
    }
}

fn numbered(line: &str) -> Option<(&str, &str)> {
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let text = line[digits..]
        .strip_prefix(". ")
        .or(line[digits..].strip_prefix(") "))?;
    Some((&line[..digits], text))
}

/// Plain text with `**bold**` and `` `code` `` kept as spans; links keep their label.
pub fn inline(source: &str) -> Vec<Span> {
    let text = strip_links(source);
    let mut spans: Vec<Span> = Vec::new();
    let mut bold = false;
    let mut code = false;
    let mut current = String::new();
    let mut chars = text.chars().peekable();
    let push = |current: &mut String,
                bold: bool,
                code: bool,
                spans: &mut Vec<Span>| {
        if !current.is_empty() {
            spans.push(Span {
                text: std::mem::take(current),
                bold,
                code,
            });
        }
    };
    while let Some(c) = chars.next() {
        match c {
            '`' => {
                push(&mut current, bold, code, &mut spans);
                code = !code;
            }
            '*' | '_' if !code && chars.peek() == Some(&c) => {
                chars.next();
                push(&mut current, bold, code, &mut spans);
                bold = !bold;
            }
            '\\' if !code => {
                if let Some(next) = chars.next() {
                    current.push(next);
                }
            }
            _ => current.push(c),
        }
    }
    push(&mut current, bold, code, &mut spans);
    spans
}

/// `[label](url)` and `![alt](url)` become `label` / `alt`.
fn strip_links(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let mut rest = source;
    while let Some(start) = rest.find('[') {
        let label_end = rest[start..].find("](").map(|i| start + i);
        let url_end =
            label_end.and_then(|l| rest[l..].find(')').map(|i| l + i));
        match (label_end, url_end) {
            (Some(label_end), Some(url_end)) => {
                let before = rest[..start]
                    .strip_suffix('!')
                    .unwrap_or(&rest[..start]);
                out.push_str(before);
                out.push_str(&rest[start + 1..label_end]);
                rest = &rest[url_end + 1..];
            }
            _ => break,
        }
    }
    out.push_str(rest);
    out
}

pub fn plain(spans: &[Span]) -> String {
    spans.iter().map(|s| s.text.as_str()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn span(text: &str) -> Span {
        Span {
            text: text.into(),
            bold: false,
            code: false,
        }
    }

    #[test]
    fn frontmatter_gives_the_title() {
        let (title, body) = split_frontmatter(
            "---\nid: x\ntitle: \"Hello\"\nurl: u\n---\n\n# Body\n",
        );
        assert_eq!(title.as_deref(), Some("Hello"));
        assert_eq!(body, "# Body\n");
        assert_eq!(split_frontmatter("# No front"), (None, "# No front"));
    }

    #[test]
    fn blocks_follow_markdown_structure() {
        let blocks = parse(
            "# Title\n\nline one\nline two\n\n- a\n  - b\n1. first\n- [x] done\n> quote\n---\n```\nlet x = 1;\n```\n",
        );
        assert_eq!(
            blocks,
            vec![
                Block::Heading(1, vec![span("Title")]),
                Block::Paragraph(vec![span("line one line two")]),
                Block::Bullet(0, vec![span("a")]),
                Block::Bullet(1, vec![span("b")]),
                Block::Numbered("1".into(), vec![span("first")]),
                Block::Task(true, vec![span("done")]),
                Block::Quote(vec![span("quote")]),
                Block::Rule,
                Block::Code("let x = 1;".into()),
            ]
        );
    }

    #[test]
    fn inline_keeps_bold_and_code_and_drops_link_targets() {
        assert_eq!(
            inline("see **the** [docs](https://x) and `ls`"),
            vec![
                span("see "),
                Span {
                    text: "the".into(),
                    bold: true,
                    code: false
                },
                span(" docs and "),
                Span {
                    text: "ls".into(),
                    bold: false,
                    code: true
                },
            ]
        );
        assert_eq!(plain(&inline("![img](a.png) \\*star")), "img *star");
    }
}
