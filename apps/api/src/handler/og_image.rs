//! Link-preview images for public documents.
//!
//! A pasted link to a public document should be recognisable at a glance,
//! so every document gets its own 1200×630 card with its title rather than
//! the app icon. The card is laid out as SVG here and rasterised with resvg.
//!
//! Text is set in Noto Sans JP Bold, compiled into the binary: the Lambda
//! has no system fonts, and titles are mostly Japanese. SVG has no line
//! wrapping, so lines are broken here, measured with the same font.

use std::sync::{Arc, LazyLock};

use resvg::{tiny_skia, usvg};

const FONT: &[u8] =
    include_bytes!("../../assets/fonts/NotoSansJP-Bold.otf");
const FONT_FAMILY: &str = "Noto Sans JP";

pub const WIDTH: u32 = 1200;
pub const HEIGHT: u32 = 630;
const MARGIN_X: f32 = 80.0;
const TEXT_WIDTH: f32 = WIDTH as f32 - MARGIN_X * 2.0;
/// Band the title may occupy, between the site name and the footer.
const TITLE_TOP: f32 = 190.0;
const TITLE_BOTTOM: f32 = 465.0;
const TITLE_SIZES: [f32; 4] = [64.0, 56.0, 48.0, 42.0];
const LINE_HEIGHT: f32 = 1.38;
/// A trailing parenthetical is set this much smaller on its own line.
const SUFFIX_SCALE: f32 = 0.7;

const BACKGROUND: &str = "#0B1530";
const ACCENT: &str = "#2563EB";
const MUTED: &str = "#93B4F5";
const SUBTLE: &str = "#C9D6F2";

static FACE: LazyLock<ttf_parser::Face<'static>> = LazyLock::new(|| {
    ttf_parser::Face::parse(FONT, 0).expect("bundled font parses")
});

static OPTIONS: LazyLock<usvg::Options<'static>> = LazyLock::new(|| {
    let mut db = usvg::fontdb::Database::new();
    db.load_font_data(FONT.to_vec());
    usvg::Options {
        font_family: FONT_FAMILY.to_string(),
        fontdb: Arc::new(db),
        ..usvg::Options::default()
    }
});

/// What the card says.
pub struct OgCard<'a> {
    /// Small line above the title: the repository the document lives in.
    pub kicker: &'a str,
    pub title: &'a str,
    /// Host printed in the footer, e.g. `planetlibrary.txcloud.app`.
    pub host: &'a str,
}

/// Render the card as PNG bytes.
pub fn render_png(card: &OgCard<'_>) -> errors::Result<Vec<u8>> {
    let svg = card_svg(card);
    let tree = usvg::Tree::from_str(&svg, &OPTIONS).map_err(|e| {
        errors::Error::internal_server_error(format!("og image svg: {e}"))
    })?;
    let mut pixmap =
        tiny_skia::Pixmap::new(WIDTH, HEIGHT).ok_or_else(|| {
            errors::Error::internal_server_error("og image pixmap")
        })?;
    resvg::render(
        &tree,
        tiny_skia::Transform::default(),
        &mut pixmap.as_mut(),
    );
    pixmap.encode_png().map_err(|e| {
        errors::Error::internal_server_error(format!("og image png: {e}"))
    })
}

/// Lay the card out as an SVG document.
pub fn card_svg(card: &OgCard<'_>) -> String {
    let (main, suffix) = split_suffix(card.title.trim());
    let layout = fit_title(main, suffix);

    let mut body = String::new();
    let mut y = TITLE_TOP + layout.size;
    for line in &layout.lines {
        body += &text(MARGIN_X, y, layout.size, "#FFFFFF", "start", line);
        y += layout.size * LINE_HEIGHT;
    }
    if let Some(suffix) = &layout.suffix {
        let size = layout.size * SUFFIX_SCALE;
        y += size - layout.size;
        // A full-width bracket carries half an em of space on its left;
        // hang it so the text lines up with the title above.
        let x = if suffix.starts_with('（') {
            MARGIN_X - size * 0.5
        } else {
            MARGIN_X
        };
        body += &text(x, y, size, SUBTLE, "start", suffix);
    }

    let kicker = ellipsize(card.kicker.trim(), 34.0, TEXT_WIDTH);
    let host = ellipsize(card.host, 28.0, 560.0);
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" viewBox="0 0 {WIDTH} {HEIGHT}">
<rect width="{WIDTH}" height="{HEIGHT}" fill="{BACKGROUND}"/>
<rect width="{WIDTH}" height="10" fill="{ACCENT}"/>
{kicker}{body}<circle cx="122" cy="530" r="30" fill="none" stroke="#FFFFFF" stroke-width="10"/>
<path d="M86 548 Q122 520 160 506" fill="none" stroke="{ACCENT}" stroke-width="10" stroke-linecap="round"/>
{library}{host}</svg>"##,
        kicker = text(MARGIN_X, 130.0, 34.0, MUTED, "start", &kicker),
        library = text(176.0, 542.0, 32.0, "#FFFFFF", "start", "Library"),
        host = text(1120.0, 542.0, 28.0, MUTED, "end", &host),
    )
}

fn text(
    x: f32,
    y: f32,
    size: f32,
    fill: &str,
    anchor: &str,
    s: &str,
) -> String {
    if s.is_empty() {
        return String::new();
    }
    format!(
        "<text x=\"{x}\" y=\"{y}\" font-size=\"{size}\" fill=\"{fill}\" text-anchor=\"{anchor}\" font-family=\"{FONT_FAMILY}\" font-weight=\"700\" xml:space=\"preserve\">{}</text>\n",
        xml_escape(s)
    )
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            // XML 1.0 forbids most control characters outright.
            c if (c as u32) < 0x20 => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

struct TitleLayout {
    size: f32,
    lines: Vec<String>,
    suffix: Option<String>,
}

/// Pick the largest size at which the title fits the band; at the smallest
/// size whatever does not fit is cut with an ellipsis.
fn fit_title(main: &str, suffix: Option<&str>) -> TitleLayout {
    let band = TITLE_BOTTOM - TITLE_TOP;
    let mut last = None;
    for size in TITLE_SIZES {
        let suffix_height = if suffix.is_some() {
            size * SUFFIX_SCALE * LINE_HEIGHT
        } else {
            0.0
        };
        let max_lines = (((band - suffix_height) / (size * LINE_HEIGHT))
            .floor() as usize)
            .max(1);
        let lines = wrap(main, size, TEXT_WIDTH);
        if lines.len() <= max_lines {
            return TitleLayout {
                size,
                lines,
                suffix: suffix
                    .map(|s| ellipsize(s, size * SUFFIX_SCALE, TEXT_WIDTH)),
            };
        }
        last = Some((size, lines, max_lines));
    }
    let (size, mut lines, max_lines) = last.expect("at least one size");
    lines.truncate(max_lines);
    if let Some(tail) = lines.last_mut() {
        *tail = ellipsize(&format!("{tail}…"), size, TEXT_WIDTH);
    }
    TitleLayout {
        size,
        lines,
        suffix: suffix
            .map(|s| ellipsize(s, size * SUFFIX_SCALE, TEXT_WIDTH)),
    }
}

/// Split a trailing `（…）` or `(…)` off the title so it can go on its own,
/// smaller line. A title that is nothing but a parenthetical stays whole.
fn split_suffix(title: &str) -> (&str, Option<&str>) {
    for (open, close) in [('（', '）'), ('(', ')')] {
        if !title.ends_with(close) {
            continue;
        }
        if let Some(start) = title.rfind(open) {
            let main = title[..start].trim_end();
            if !main.is_empty() {
                return (main, Some(&title[start..]));
            }
        }
    }
    (title, None)
}

fn advance(c: char, size: f32) -> f32 {
    let face = &*FACE;
    let units = face
        .glyph_index(c)
        .and_then(|g| face.glyph_hor_advance(g))
        .map(f32::from)
        .unwrap_or(face.units_per_em() as f32);
    units * size / face.units_per_em() as f32
}

fn width(s: &str, size: f32) -> f32 {
    s.chars().map(|c| advance(c, size)).sum()
}

/// Cut `s` to `max` wide, ending in an ellipsis when anything was dropped.
fn ellipsize(s: &str, size: f32, max: f32) -> String {
    if width(s, size) <= max {
        return s.to_string();
    }
    let budget = max - advance('…', size);
    let mut out = String::new();
    let mut used = 0.0;
    for c in s.chars() {
        let w = advance(c, size);
        if used + w > budget {
            break;
        }
        used += w;
        out.push(c);
    }
    let mut out = out.trim_end().trim_end_matches('…').to_string();
    out.push('…');
    out
}

/// Characters a line may not start with (Japanese kinsoku shori).
fn no_line_start(c: char) -> bool {
    "、。，．,.）)」』】〕〉》・ー…！？!?：；:;ぁぃぅぇぉっゃゅょァィゥェォッャュョ"
        .contains(c)
}

/// Characters a line may not end with.
fn no_line_end(c: char) -> bool {
    "（(「『【〔〈《".contains(c)
}

/// A line may break after one of these with no visual damage.
fn good_break_after(c: char) -> bool {
    c.is_whitespace() || "、。，,―—–-・/：:".contains(c)
}

/// Units that are never split: a run of Latin letters/digits is one word,
/// any other character stands alone.
fn tokens(s: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in s.chars() {
        let wordish = c.is_ascii_alphanumeric() || "'’_".contains(c);
        match out.last_mut() {
            Some(last)
                if wordish
                    && last.chars().last().is_some_and(|p| {
                        p.is_ascii_alphanumeric() || "'’_".contains(p)
                    }) =>
            {
                last.push(c)
            }
            _ => out.push(c.to_string()),
        }
    }
    out
}

/// Break `s` into lines no wider than `max`, preferring natural breaks.
fn wrap(s: &str, size: f32, max: f32) -> Vec<String> {
    let mut lines: Vec<Vec<String>> = Vec::new();
    let mut line: Vec<String> = Vec::new();
    let mut used = 0.0;
    for token in tokens(s) {
        let w = width(&token, size);
        let first = token.chars().next().unwrap_or(' ');
        if used + w <= max || line.is_empty() || no_line_start(first) {
            if line.is_empty() && first.is_whitespace() {
                continue;
            }
            used += w;
            line.push(token);
            continue;
        }
        // Back up to the last natural break if it leaves the line at least
        // half full, so a word like ナンバー is not split across lines.
        let mut cut = line.len();
        let mut acc = 0.0;
        let mut best = None;
        for (i, t) in line.iter().enumerate() {
            acc += width(t, size);
            let last = t.chars().last().unwrap_or(' ');
            if good_break_after(last) && acc >= max * 0.5 {
                best = Some(i + 1);
            }
        }
        if let Some(b) = best {
            cut = b;
        }
        // Never leave an opening bracket dangling at the end of a line.
        while cut > 1
            && line[cut - 1].chars().last().is_some_and(no_line_end)
        {
            cut -= 1;
        }
        let rest = line.split_off(cut);
        lines.push(std::mem::take(&mut line));
        line = rest
            .into_iter()
            .skip_while(|t| t.chars().all(char::is_whitespace))
            .collect();
        if first.is_whitespace() && line.is_empty() {
            used = 0.0;
            continue;
        }
        line.push(token);
        used = line.iter().map(|t| width(t, size)).sum();
    }
    if !line.is_empty() {
        lines.push(line);
    }
    lines
        .into_iter()
        .map(|l| l.concat().trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TITLE: &str =
        "ドッグランの受付 ― 事前受付、店頭端末、会員ナンバー（Field Cafe Edition）";

    #[test]
    fn trailing_parenthetical_moves_to_its_own_line() {
        assert_eq!(
            split_suffix(TITLE),
            (
                "ドッグランの受付 ― 事前受付、店頭端末、会員ナンバー",
                Some("（Field Cafe Edition）")
            )
        );
        assert_eq!(split_suffix("（注意）"), ("（注意）", None));
    }

    #[test]
    fn lines_fit_and_words_stay_whole() {
        let (main, _) = split_suffix(TITLE);
        let lines = wrap(main, 64.0, TEXT_WIDTH);
        assert!(lines.len() >= 2, "{lines:?}");
        for line in &lines {
            assert!(width(line, 64.0) <= TEXT_WIDTH + 64.0, "{line}");
            assert!(!line.starts_with('、'), "{line}");
        }
        assert!(lines.iter().any(|l| l.contains("ナンバー")), "{lines:?}");
    }

    #[test]
    fn latin_words_are_not_split() {
        let lines = wrap(
            "Getting started with the TACHYON Field mobile application for administrators",
            64.0,
            TEXT_WIDTH,
        );
        assert!(lines.len() > 1);
        for line in &lines {
            assert!(!line.starts_with(' ') && !line.ends_with(' '));
            for word in line.split(' ') {
                assert!(
                    "Getting started with the TACHYON Field mobile application for administrators"
                        .split(' ')
                        .any(|w| w == word),
                    "split word: {word}"
                );
            }
        }
    }

    #[test]
    fn a_very_long_title_is_cut_with_an_ellipsis() {
        let long = "とても長いタイトル".repeat(30);
        let layout = fit_title(&long, None);
        assert_eq!(layout.size, *TITLE_SIZES.last().unwrap());
        assert!(layout.lines.last().unwrap().ends_with('…'));
    }

    #[test]
    fn markup_in_titles_is_escaped() {
        let svg = card_svg(&OgCard {
            kicker: "<script>",
            title: "a & b </text><text>",
            host: "example.test",
        });
        assert!(svg.contains("&lt;script&gt;"));
        assert!(svg.contains("a &amp; b &lt;/text&gt;"));
    }

    #[test]
    fn renders_a_png() {
        let png = render_png(&OgCard {
            kicker: "TACHYON Field ユーザーガイド",
            title: TITLE,
            host: "planetlibrary.txcloud.app",
        })
        .unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        if let Ok(dir) = std::env::var("OG_IMAGE_SAMPLE_DIR") {
            std::fs::write(format!("{dir}/og-ja.png"), &png).unwrap();
            let en = render_png(&OgCard {
                kicker: "Library",
                title:
                    "Getting started with local workspaces and the ly CLI",
                host: "planetlibrary.txcloud.app",
            })
            .unwrap();
            std::fs::write(format!("{dir}/og-en.png"), en).unwrap();
        }
    }
}
