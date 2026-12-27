//! The document model the editor works on.
//!
//! `get_data` returns a record as markdown with YAML front matter, and
//! `update_data` takes the same shape back. The editor keeps the front
//! matter as it came, apart from the title, and turns the body into blocks
//! and back. Anything it does not recognise stays a paragraph with its text
//! as written, so saving a document the user did not touch does not change
//! what it says.

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    Paragraph,
    Heading(u8),
    Bullet,
    Numbered,
    Todo(bool),
    Quote,
    /// A fenced code block and its info string.
    Code(String),
    Divider,
}

impl Kind {
    pub fn is_list(&self) -> bool {
        matches!(self, Kind::Bullet | Kind::Numbered | Kind::Todo(_))
    }

    /// What a new block made by Return after this one becomes.
    pub fn next(&self) -> Kind {
        match self {
            Kind::Bullet => Kind::Bullet,
            Kind::Numbered => Kind::Numbered,
            Kind::Todo(_) => Kind::Todo(false),
            _ => Kind::Paragraph,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Block {
    pub kind: Kind,
    /// Leading spaces of a list item, kept so nesting survives a save.
    pub indent: usize,
    pub text: String,
}

impl Block {
    pub fn new(kind: Kind, text: impl Into<String>) -> Self {
        Self {
            kind,
            indent: 0,
            text: text.into(),
        }
    }
}

// ---- front matter -----------------------------------------------------------

/// The front matter's inner lines (without the `---` fences), and the body.
pub fn split_frontmatter(source: &str) -> (Option<&str>, &str) {
    let Some(rest) = source.strip_prefix("---\n") else {
        return (None, source);
    };
    let (inner, body) = if let Some(body) = rest.strip_prefix("---") {
        ("", body)
    } else if let Some(end) = rest.find("\n---") {
        (&rest[..end], &rest[end + 4..])
    } else {
        return (None, source);
    };
    let body = body.trim_start_matches('-');
    let body = body.strip_prefix('\n').unwrap_or(body);
    (Some(inner), body)
}

pub fn title_of(frontmatter: &str) -> Option<String> {
    frontmatter.lines().find_map(|line| {
        let value = line.strip_prefix("title:")?.trim();
        let value = if value.starts_with('"') {
            serde_json::from_str::<String>(value)
                .unwrap_or_else(|_| value.trim_matches('"').to_string())
        } else {
            value.trim_matches('\'').to_string()
        };
        (!value.is_empty()).then_some(value)
    })
}

/// The front matter with `title` set, quoted so any text is valid YAML.
pub fn with_title(frontmatter: &str, title: &str) -> String {
    let line = format!(
        "title: {}",
        serde_json::to_string(title.trim()).unwrap_or_default()
    );
    let mut replaced = false;
    let mut lines: Vec<String> = frontmatter
        .lines()
        .map(|existing| {
            if existing.starts_with("title:") && !replaced {
                replaced = true;
                line.clone()
            } else {
                existing.to_string()
            }
        })
        .collect();
    if !replaced {
        lines.push(line);
    }
    lines.join("\n")
}

/// The whole document `update_data` expects.
pub fn document(frontmatter: &str, title: &str, blocks: &[Block]) -> String {
    format!(
        "---\n{}\n---\n{}",
        with_title(frontmatter, title),
        serialize(blocks)
    )
}

// ---- body -------------------------------------------------------------------

fn fence(line: &str) -> Option<&str> {
    line.trim_start().strip_prefix("```").map(str::trim)
}

fn is_divider(line: &str) -> bool {
    let line = line.trim();
    line.len() >= 3
        && ['-', '*', '_']
            .iter()
            .any(|c| line.chars().all(|ch| ch == *c))
}

fn heading(line: &str) -> Option<(u8, &str)> {
    let hashes = line.chars().take_while(|c| *c == '#').count();
    if (1..=6).contains(&hashes) {
        let rest = &line[hashes..];
        if let Some(text) = rest.strip_prefix(' ') {
            return Some((hashes as u8, text.trim_end()));
        }
        if rest.is_empty() {
            return Some((hashes as u8, ""));
        }
    }
    None
}

/// A list item: its kind, leading spaces and text.
fn list_item(line: &str) -> Option<(Kind, usize, &str)> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    let rest = &line[indent..];
    for marker in ["- ", "* ", "+ "] {
        if let Some(item) = rest.strip_prefix(marker) {
            for (prefix, done) in [("[ ] ", false), ("[x] ", true), ("[X] ", true)] {
                if let Some(text) = item.strip_prefix(prefix) {
                    return Some((Kind::Todo(done), indent, text));
                }
            }
            for (prefix, done) in [("[ ]", false), ("[x]", true), ("[X]", true)] {
                if item == prefix {
                    return Some((Kind::Todo(done), indent, ""));
                }
            }
            return Some((Kind::Bullet, indent, item));
        }
    }
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 {
        if let Some(text) = rest[digits..].strip_prefix(". ") {
            return Some((Kind::Numbered, indent, text));
        }
    }
    None
}

fn quote(line: &str) -> Option<&str> {
    let rest = line.strip_prefix('>')?;
    Some(rest.strip_prefix(' ').unwrap_or(rest))
}

fn flush(blocks: &mut Vec<Block>, lines: &mut Vec<&str>, kind: Kind) {
    if !lines.is_empty() {
        blocks.push(Block::new(kind, lines.join("\n")));
        lines.clear();
    }
}

pub fn parse(body: &str) -> Vec<Block> {
    let mut blocks: Vec<Block> = Vec::new();
    let mut paragraph: Vec<&str> = Vec::new();
    let mut quoted: Vec<&str> = Vec::new();
    let mut lines = body.lines();

    while let Some(line) = lines.next() {
        if quote(line).is_none() {
            flush(&mut blocks, &mut quoted, Kind::Quote);
        }
        if let Some(info) = fence(line) {
            flush(&mut blocks, &mut paragraph, Kind::Paragraph);
            let mut code = Vec::new();
            for inner in lines.by_ref() {
                if fence(inner) == Some("") {
                    break;
                }
                code.push(inner);
            }
            blocks.push(Block::new(
                Kind::Code(info.to_string()),
                code.join("\n"),
            ));
        } else if line.trim().is_empty() {
            flush(&mut blocks, &mut paragraph, Kind::Paragraph);
        } else if let Some(text) = quote(line) {
            flush(&mut blocks, &mut paragraph, Kind::Paragraph);
            quoted.push(text);
        } else if paragraph.is_empty() && is_divider(line) {
            blocks.push(Block::new(Kind::Divider, ""));
        } else if let Some((level, text)) = heading(line) {
            flush(&mut blocks, &mut paragraph, Kind::Paragraph);
            blocks.push(Block::new(Kind::Heading(level), text));
        } else if let Some((kind, indent, text)) = list_item(line) {
            flush(&mut blocks, &mut paragraph, Kind::Paragraph);
            blocks.push(Block {
                kind,
                indent,
                text: text.to_string(),
            });
        } else {
            paragraph.push(line);
        }
    }
    flush(&mut blocks, &mut quoted, Kind::Quote);
    flush(&mut blocks, &mut paragraph, Kind::Paragraph);
    blocks
}

pub fn serialize(blocks: &[Block]) -> String {
    let mut out = String::new();
    let mut previous: Option<&Kind> = None;
    // Numbered items count per indent within an unbroken run of list items.
    let mut numbers: Vec<(usize, usize)> = Vec::new();
    for block in blocks {
        if block.kind == Kind::Paragraph && block.text.trim().is_empty() {
            continue;
        }
        if let Some(previous) = previous {
            // Items of one list sit on consecutive lines; a bullet list and a
            // numbered one are separate lists.
            let numbered = |k: &Kind| *k == Kind::Numbered;
            let tight = previous.is_list()
                && block.kind.is_list()
                && numbered(previous) == numbered(&block.kind);
            out.push_str(if tight { "\n" } else { "\n\n" });
        }
        if !block.kind.is_list() {
            numbers.clear();
        }
        let pad = " ".repeat(block.indent);
        match &block.kind {
            Kind::Paragraph => out.push_str(&block.text),
            Kind::Heading(level) => {
                out.push_str(&"#".repeat(*level as usize));
                out.push(' ');
                out.push_str(&block.text);
            }
            Kind::Bullet => out.push_str(&format!("{pad}- {}", block.text)),
            Kind::Todo(done) => out.push_str(&format!(
                "{pad}- [{}] {}",
                if *done { "x" } else { " " },
                block.text
            )),
            Kind::Numbered => {
                numbers.retain(|(indent, _)| *indent <= block.indent);
                let number = match numbers.last_mut() {
                    Some((indent, n)) if *indent == block.indent => {
                        *n += 1;
                        *n
                    }
                    _ => {
                        numbers.push((block.indent, 1));
                        1
                    }
                };
                out.push_str(&format!("{pad}{number}. {}", block.text));
            }
            Kind::Quote => {
                let lines: Vec<String> = block
                    .text
                    .split('\n')
                    .map(|line| {
                        if line.is_empty() {
                            ">".to_string()
                        } else {
                            format!("> {line}")
                        }
                    })
                    .collect();
                out.push_str(&lines.join("\n"));
            }
            Kind::Code(info) => {
                out.push_str(&format!("```{info}\n{}\n```", block.text));
            }
            Kind::Divider => out.push_str("---"),
        }
        previous = Some(&block.kind);
    }
    if !out.is_empty() {
        out.push('\n');
    }
    out
}

// ---- editing ----------------------------------------------------------------

/// Typing a markdown marker at the start of a paragraph turns it into that
/// kind of block, the way Notion does: `# `, `- `, `[] `, `1. `, `> `,
/// ```` ``` ```` and `---`.
pub fn shortcut(text: &str) -> Option<(Kind, String)> {
    if text == "---" {
        return Some((Kind::Divider, String::new()));
    }
    if let Some(rest) = text.strip_prefix("```") {
        return Some((Kind::Code(String::new()), rest.to_string()));
    }
    let rules: [(&str, Kind); 10] = [
        ("### ", Kind::Heading(3)),
        ("## ", Kind::Heading(2)),
        ("# ", Kind::Heading(1)),
        ("- [ ] ", Kind::Todo(false)),
        ("[ ] ", Kind::Todo(false)),
        ("[] ", Kind::Todo(false)),
        ("- ", Kind::Bullet),
        ("* ", Kind::Bullet),
        ("1. ", Kind::Numbered),
        ("> ", Kind::Quote),
    ];
    rules.into_iter().find_map(|(marker, kind)| {
        text.strip_prefix(marker).map(|rest| (kind, rest.to_string()))
    })
}

/// When `new` is `old` with one line break typed into it, the text on
/// either side of that break.
pub fn inserted_newline(old: &str, new: &str) -> Option<(String, String)> {
    if new.len() != old.len() + 1 {
        return None;
    }
    let prefix = old
        .char_indices()
        .zip(new.chars())
        .find(|((_, a), b)| a != b)
        .map_or(old.len(), |((i, _), _)| i);
    let after = new[prefix..].strip_prefix('\n')?;
    (after == &old[prefix..])
        .then(|| (new[..prefix].to_string(), after.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn front_matter_splits_and_keeps_its_lines() {
        let (fm, body) = split_frontmatter(
            "---\nid: d1\ntitle: \"Hi: there\"\n---\n# Body\n",
        );
        assert_eq!(fm, Some("id: d1\ntitle: \"Hi: there\""));
        assert_eq!(body, "# Body\n");
        assert_eq!(title_of(fm.unwrap()).as_deref(), Some("Hi: there"));
        assert_eq!(
            split_frontmatter("no front matter"),
            (None, "no front matter")
        );
    }

    #[test]
    fn title_is_replaced_or_added_quoted() {
        assert_eq!(
            with_title("id: d1\ntitle: Old", "New \"one\""),
            "id: d1\ntitle: \"New \\\"one\\\"\""
        );
        assert_eq!(with_title("id: d1", "T"), "id: d1\ntitle: \"T\"");
        let doc = document(
            "id: d1\ntitle: Old",
            "New",
            &[Block::new(Kind::Paragraph, "x")],
        );
        assert_eq!(doc, "---\nid: d1\ntitle: \"New\"\n---\nx\n");
    }

    #[test]
    fn blocks_are_recognised() {
        let blocks = parse(
            "# Title\n\nSome *text*\nmore\n\n- a\n  - b\n- [x] done\n1. one\n2. two\n\n> quoted\n> lines\n\n```rust\nfn x() {}\n```\n\n---\n| a | b |\n",
        );
        let kinds: Vec<_> = blocks.iter().map(|b| b.kind.clone()).collect();
        assert_eq!(
            kinds,
            vec![
                Kind::Heading(1),
                Kind::Paragraph,
                Kind::Bullet,
                Kind::Bullet,
                Kind::Todo(true),
                Kind::Numbered,
                Kind::Numbered,
                Kind::Quote,
                Kind::Code("rust".into()),
                Kind::Divider,
                Kind::Paragraph,
            ]
        );
        assert_eq!(blocks[1].text, "Some *text*\nmore");
        assert_eq!(blocks[3].indent, 2);
        assert_eq!(blocks[7].text, "quoted\nlines");
        assert_eq!(blocks[8].text, "fn x() {}");
    }

    #[test]
    fn an_untouched_document_round_trips() {
        let body = "# Title\n\nSome *text*\nmore\n\n- a\n  - b\n- [x] done\n- [ ] todo\n\n1. one\n2. two\n\n> quoted\n> lines\n\n```rust\nfn x() {}\n```\n\n---\n\n| a | b |\n| - | - |\n";
        assert_eq!(serialize(&parse(body)), body);
    }

    #[test]
    fn empty_paragraphs_are_dropped_and_numbers_restart() {
        let blocks = vec![
            Block::new(Kind::Numbered, "a"),
            Block::new(Kind::Numbered, "b"),
            Block::new(Kind::Paragraph, ""),
            Block::new(Kind::Paragraph, "break"),
            Block::new(Kind::Numbered, "c"),
        ];
        assert_eq!(serialize(&blocks), "1. a\n2. b\n\nbreak\n\n1. c\n");
    }

    #[test]
    fn shortcuts_turn_paragraphs_into_blocks() {
        assert_eq!(shortcut("# Hi"), Some((Kind::Heading(1), "Hi".into())));
        assert_eq!(shortcut("## "), Some((Kind::Heading(2), "".into())));
        assert_eq!(shortcut("- item"), Some((Kind::Bullet, "item".into())));
        assert_eq!(shortcut("[] "), Some((Kind::Todo(false), "".into())));
        assert_eq!(shortcut("1. "), Some((Kind::Numbered, "".into())));
        assert_eq!(shortcut("> "), Some((Kind::Quote, "".into())));
        assert_eq!(
            shortcut("```"),
            Some((Kind::Code("".into()), "".into()))
        );
        assert_eq!(shortcut("---"), Some((Kind::Divider, "".into())));
        assert_eq!(shortcut("plain"), None);
        assert_eq!(shortcut("#hashtag"), None);
    }

    #[test]
    fn a_typed_line_break_splits_the_text() {
        assert_eq!(
            inserted_newline("hello", "hel\nlo"),
            Some(("hel".into(), "lo".into()))
        );
        assert_eq!(
            inserted_newline("hello", "hello\n"),
            Some(("hello".into(), "".into()))
        );
        assert_eq!(
            inserted_newline("日本語", "日本\n語"),
            Some(("日本".into(), "語".into()))
        );
        assert_eq!(inserted_newline("hello", "hellox"), None);
        assert_eq!(inserted_newline("a", "a\n\n"), None);
    }
}
