//! library native — Library rendered with native views through Whisker.
//!
//! Screens: sign-in → organizations → repositories → documents → reader.

mod api;
mod auth;
mod http;
mod markdown;

use api::{DataSummary, Org, Repo};
use auth::Session;
use markdown::Block;
use whisker::css::{BorderStyle, FontWeight, Overflow, TextAlign};
use whisker::prelude::*;
use whisker_router::{Outlet, Router, routes, use_navigator, use_param};
use whisker_safe_area::safe_area_insets;

const BACKGROUND: u32 = 0xF2F2F7;
const SURFACE: u32 = 0xFFFFFF;
const LABEL: u32 = 0x000000;
const SECONDARY: u32 = 0x8E8E93;
const SEPARATOR: u32 = 0xD1D1D6;
const TINT: u32 = 0x007AFF;
const DANGER: u32 = 0xFF3B30;
const CODE_BACKGROUND: u32 = 0xF2F2F7;

#[derive(Clone, Copy)]
struct AppState {
    session: RwSignal<Option<Session>>,
}

fn session() -> RwSignal<Option<Session>> {
    use_context::<AppState>()
        .expect("AppState is provided by app()")
        .session
}

#[whisker::main]
pub fn app() -> Element {
    provide_context(AppState {
        session: signal(auth::load()),
    });
    render! {
        Router(
            routes: routes! {
                Stack {
                    Route(path: "", component: Home)
                    Route(path: "org/:org", component: Repos)
                    Route(path: "repo/:org/:repo", component: Documents)
                    Route(path: "doc/:org/:repo/:id", component: Reader)
                }
            },
        ) {
            Outlet {
            }
        }
    }
}

// ---- styles ---------------------------------------------------------------

fn column() -> Css {
    Css::new()
        .display_flex()
        .flex_direction(FlexDirection::Column)
}

fn row() -> Css {
    Css::new()
        .display_flex()
        .flex_direction(FlexDirection::Row)
        .align_items(AlignItems::Center)
}

fn screen(color: u32) -> Css {
    column()
        .flex_grow(1.0)
        .flex_shrink(1.0)
        .min_height(px(0))
        .background_color(Color::hex(color))
}

fn text(size: f32, color: u32) -> Css {
    Css::new().font_size(px(size)).color(Color::hex(color))
}

fn hairline() -> Border {
    Border::new()
        .width(px(0.5))
        .style(BorderStyle::Solid)
        .color(Color::hex(SEPARATOR))
}

fn param(name: &str) -> String {
    use_param(name).get_untracked().unwrap_or_default()
}

// ---- shared pieces --------------------------------------------------------

/// The navigation bar: a back button when `back` is non-empty, then a large title.
#[component]
fn header(title: String, back: String, subtitle: String) -> Element {
    let nav = use_navigator();
    let go_back = Callback::new(move |_: ()| {
        let _ = nav.back();
    });
    let insets = safe_area_insets();
    let has_back = !back.is_empty();
    let has_subtitle = !subtitle.is_empty();
    let has_title = !title.is_empty();
    let title = signal(title.clone());
    let back = signal(back.clone());
    let subtitle = signal(subtitle.clone());
    render! {
        View(
            style: computed(move || {
                column()
                    .padding_top(px(insets.get().top as f32))
                    .background_color(Color::hex(SURFACE))
            }),
        ) {
            View(
                style: row()
                    .height(px(44))
                    .padding_left(px(8))
                    .padding_right(px(16)),
            ) {
                Show(when: move || has_back) {
                    View(on_tap: move |_| go_back.call(), style: row().padding(px(8)).gap(px(4))) {
                        Text(value: "‹", style: text(30.0, TINT).margin_top(px(-4)))
                        Text(value: back, max_lines: 1u32, style: text(17.0, TINT))
                    }
                }
            }
            View(
                style: column()
                    .padding_left(px(16))
                    .padding_right(px(16))
                    .padding_bottom(px(10))
                    .gap(px(2)),
            ) {
                Show(when: move || has_title) {
                    Text(
                        value: title,
                        max_lines: 2u32,
                        style: text(32.0, LABEL)
                            .font_weight(FontWeight::Bold)
                            .letter_spacing(px(0.3)),
                    )
                }
                Show(when: move || has_subtitle) {
                    Text(value: subtitle, max_lines: 1u32, style: text(15.0, SECONDARY))
                }
            }
        }
    }
}

/// One tappable list row with a title, optional detail and badge, and a chevron.
#[component]
fn row_item(
    title: String,
    detail: String,
    badge: String,
    on_open: Callback<()>,
) -> Element {
    let has_detail = !detail.is_empty();
    let has_badge = !badge.is_empty();
    let title = signal(title.clone());
    let detail = signal(detail.clone());
    let badge = signal(badge.clone());
    render! {
        View(
            on_tap: move |_| on_open.call(),
            style: row()
                .padding_left(px(16))
                .background_color(Color::hex(SURFACE)),
        ) {
            View(
                style: row()
                    .flex_grow(1.0)
                    .flex_shrink(1.0)
                    .padding_top(px(11))
                    .padding_bottom(px(11))
                    .padding_right(px(16))
                    .gap(px(8))
                    .border_bottom(hairline()),
            ) {
                View(style: column().flex_grow(1.0).flex_shrink(1.0).gap(px(3))) {
                    View(style: row().gap(px(8))) {
                        Text(
                            value: title,
                            max_lines: 1u32,
                            style: text(17.0, LABEL).flex_shrink(1.0),
                        )
                        Show(when: move || has_badge) {
                            Text(
                                value: badge,
                                style: text(11.0, SECONDARY)
                                    .padding((px(1), px(6)))
                                    .border_radius(px(4))
                                    .background_color(Color::hex(BACKGROUND)),
                            )
                        }
                    }
                    Show(when: move || has_detail) {
                        Text(
                            value: detail,
                            max_lines: 2u32,
                            style: text(14.0, SECONDARY).line_height(1.3),
                        )
                    }
                }
                Text(value: "›", style: text(22.0, 0xC4C4C7))
            }
        }
    }
}

/// Loading, error with retry, or empty — whatever applies besides content.
#[component]
fn status(
    loading: Signal<bool>,
    error: Signal<Option<String>>,
    empty: Signal<bool>,
    empty_label: &'static str,
    retry: RwSignal<u32>,
) -> Element {
    render! {
        View(style: column()) {
            Show(when: move || loading.get()) {
                View(style: column().align_items(AlignItems::Center).padding(px(32))) {
                    Text(value: "読み込み中…", style: text(15.0, SECONDARY))
                }
            }
            Show(when: move || error.get().is_some()) {
                View(
                    style: column()
                        .align_items(AlignItems::Center)
                        .padding(px(32))
                        .gap(px(14)),
                ) {
                    Text(
                        value: computed(move || error.get().unwrap_or_default()),
                        style: text(15.0, SECONDARY)
                            .text_align(TextAlign::Center)
                            .line_height(1.4),
                    )
                    View(
                        on_tap: move |_| retry.update(|n| *n += 1),
                        style: row()
                            .padding((px(9), px(18)))
                            .border_radius(px(18))
                            .background_color(Color::hex(TINT)),
                    ) {
                        Text(
                            value: "再読み込み",
                            style: text(15.0, SURFACE).font_weight(FontWeight::Numeric(600)),
                        )
                    }
                }
            }
            Show(when: move || !loading.get() && error.get().is_none() && empty.get()) {
                View(style: column().align_items(AlignItems::Center).padding(px(32))) {
                    Text(value: empty_label, style: text(15.0, SECONDARY))
                }
            }
        }
    }
}

// ---- screens --------------------------------------------------------------

#[component]
fn home() -> Element {
    let session = session();
    render! {
        Show(
            when: move || session.with(Option::is_some),
            fallback: || render! {
                SignIn {
                }
            },
        ) {
            Organizations {
            }
        }
    }
}

#[component]
fn sign_in() -> Element {
    let session = session();
    let busy = signal(false);
    let error = signal(None::<String>);
    let insets = safe_area_insets();
    let start = move |_| {
        if busy.get_untracked() {
            return;
        }
        busy.set(true);
        error.set(None);
        whisker::spawn_local(async move {
            match auth::sign_in().await {
                Ok(Some(signed_in)) => session.set(Some(signed_in)),
                Ok(None) => {}
                Err(message) => error.set(Some(message)),
            }
            busy.set(false);
        });
    };
    render! {
        View(
            style: computed(move || {
                screen(SURFACE)
                    .justify_content(JustifyContent::SpaceBetween)
                    .padding_top(px(insets.get().top as f32 + 96.0))
                    .padding_bottom(px(insets.get().bottom as f32 + 24.0))
                    .padding_left(px(28))
                    .padding_right(px(28))
            }),
        ) {
            View(style: column().gap(px(14))) {
                View(
                    style: row()
                        .justify_content(JustifyContent::Center)
                        .width(px(72))
                        .height(px(72))
                        .border_radius(px(18))
                        .background_color(Color::hex(LABEL)),
                ) {
                    Text(value: "L", style: text(40.0, SURFACE).font_weight(FontWeight::Bold))
                }
                Text(
                    value: "Library",
                    style: text(40.0, LABEL)
                        .font_weight(FontWeight::Bold)
                        .margin_top(px(10)),
                )
                Text(
                    value: "組織のリポジトリとドキュメントを、ネイティブの画面で読めます。",
                    style: text(17.0, SECONDARY).line_height(1.45),
                )
            }
            View(style: column().gap(px(14))) {
                Show(when: move || error.get().is_some()) {
                    Text(
                        value: computed(move || error.get().unwrap_or_default()),
                        style: text(14.0, DANGER).line_height(1.4),
                    )
                }
                View(
                    on_tap: start,
                    style: computed(move || {
                        row()
                            .justify_content(JustifyContent::Center)
                            .height(px(52))
                            .border_radius(px(14))
                            .background_color(if busy.get() {
                                Color::hex(0x7FB5FF)
                            } else {
                                Color::hex(TINT)
                            })
                    }),
                ) {
                    Text(
                        value: computed(move || {
                            if busy.get() {
                                "ログイン中…".to_string()
                            } else {
                                "Tachyon でログイン".to_string()
                            }
                        }),
                        style: text(17.0, SURFACE).font_weight(FontWeight::Numeric(600)),
                    )
                }
            }
        }
    }
}

#[component]
fn organizations() -> Element {
    let session = session();
    let nav = use_navigator();
    let open = Callback::new(move |path: String| {
        let _ = nav.push(&path);
    });
    let retry = signal(0u32);
    let orgs = resource(move || {
        retry.get();
        async move { api::organizations(session).await }
    });
    let sign_out = move |_| {
        if let Some(current) = session.get_untracked() {
            session.set(None);
            whisker::spawn_local(auth::sign_out(current));
        }
    };
    render! {
        View(style: screen(SURFACE)) {
            Header(title: "組織".to_string(), back: String::new(), subtitle: String::new())
            List(
                each: move || orgs.get().unwrap_or_default(),
                key: |org: &Org| org.username.clone(),
                children: move |org: ReadSignal<Org>| {
                    let org = org.get_untracked();
                    let path = format!("/org/{}", org.username);
                    render! {
                        RowItem(
                            title: if org.name.trim().is_empty() {
                                org.username.clone()
                            } else {
                                org.name.clone()
                            },
                            detail: org.username.clone(),
                            badge: String::new(),
                            on_open: Callback::new(move |_: ()| open.run(path.clone())),
                        )
                    }
                },
                header: move || render! {
                    View(style: column().border_top(hairline())) {
                        Status(
                            loading: computed(move || orgs.loading()),
                            error: computed(move || orgs.error()),
                            empty: computed(move || orgs.get().is_some_and(|o| o.is_empty())),
                            empty_label: "所属している組織がありません",
                            retry: retry,
                        )
                    }
                },
                footer: move || render! {
                    View(
                        style: column()
                            .align_items(AlignItems::Center)
                            .padding(px(28))
                            .padding_bottom(px(60)),
                    ) {
                        View(on_tap: sign_out, style: row().padding(px(10))) {
                            Text(value: "ログアウト", style: text(17.0, DANGER))
                        }
                    }
                },
                style: screen(SURFACE),
            )
        }
    }
}

#[component]
fn repos() -> Element {
    let session = session();
    let nav = use_navigator();
    let open = Callback::new(move |path: String| {
        let _ = nav.push(&path);
    });
    let org = param("org");
    let retry = signal(0u32);
    let fetch_org = org.clone();
    let repos = resource(move || {
        retry.get();
        let org = fetch_org.clone();
        async move { api::repos(session, org).await }
    });
    render! {
        View(style: screen(SURFACE)) {
            Header(
                title: org.clone(),
                back: "組織".to_string(),
                subtitle: "リポジトリ".to_string(),
            )
            List(
                each: move || repos.get().unwrap_or_default(),
                key: |repo: &Repo| repo.username.clone(),
                children: move |repo: ReadSignal<Repo>| {
                    let repo = repo.get_untracked();
                    let path = format!("/repo/{}/{}", org, repo.username);
                    render! {
                        RowItem(
                            title: repo.name.clone(),
                            detail: repo.description
                                .clone()
                                .unwrap_or_default()
                                .trim()
                                .to_string(),
                            badge: if repo.is_public { "公開".to_string() } else { String::new() },
                            on_open: Callback::new(move |_: ()| open.run(path.clone())),
                        )
                    }
                },
                header: move || render! {
                    View(style: column().border_top(hairline())) {
                        Status(
                            loading: computed(move || repos.loading()),
                            error: computed(move || repos.error()),
                            empty: computed(move || repos.get().is_some_and(|r| r.is_empty())),
                            empty_label: "リポジトリがありません",
                            retry: retry,
                        )
                    }
                },
                footer: || render! { View(style: column().height(px(60))) },
                style: screen(SURFACE),
            )
        }
    }
}

#[component]
fn documents() -> Element {
    let session = session();
    let nav = use_navigator();
    let open = Callback::new(move |path: String| {
        let _ = nav.push(&path);
    });
    let org = param("org");
    let repo = param("repo");
    let retry = signal(0u32);
    let (fetch_org, fetch_repo) = (org.clone(), repo.clone());
    let page = resource(move || {
        retry.get();
        let (org, repo) = (fetch_org.clone(), fetch_repo.clone());
        async move { api::data_list(session, org, repo).await }
    });
    let subtitle = computed(move || {
        page.get()
            .map(|p| format!("{} 件のドキュメント", p.total))
            .unwrap_or_default()
    });
    render! {
        View(style: screen(SURFACE)) {
            Header(title: repo.clone(), back: org.clone(), subtitle: String::new())
            View(
                style: column()
                    .padding_left(px(16))
                    .margin_top(px(-30))
                    .padding_bottom(px(10))
                    .background_color(Color::hex(SURFACE)),
            ) {
                Text(value: subtitle, style: text(15.0, SECONDARY))
            }
            List(
                each: move || page.get().map(|p| p.items).unwrap_or_default(),
                key: |item: &DataSummary| item.id.clone(),
                children: move |item: ReadSignal<DataSummary>| {
                    let item = item.get_untracked();
                    let path = format!("/doc/{}/{}/{}", org, repo, item.id);
                    let title = if item.title.trim().is_empty() {
                        "無題".to_string()
                    } else {
                        item.title.clone()
                    };
                    render! {
                        RowItem(
                            title: title,
                            detail: String::new(),
                            badge: String::new(),
                            on_open: Callback::new(move |_: ()| open.run(path.clone())),
                        )
                    }
                },
                header: move || render! {
                    View(style: column().border_top(hairline())) {
                        Status(
                            loading: computed(move || page.loading()),
                            error: computed(move || page.error()),
                            empty: computed(move || page.get().is_some_and(|p| p.items.is_empty())),
                            empty_label: "ドキュメントがありません",
                            retry: retry,
                        )
                    }
                },
                footer: || render! { View(style: column().height(px(60))) },
                style: screen(SURFACE),
            )
        }
    }
}

#[component]
fn reader() -> Element {
    let session = session();
    let org = param("org");
    let repo = param("repo");
    let id = param("id");
    let retry = signal(0u32);
    let insets = safe_area_insets();
    let doc = resource(move || {
        retry.get();
        let (org, repo, id) = (org.clone(), repo.clone(), id.clone());
        async move {
            let source = api::markdown(session, org, repo, id).await?;
            let (title, body) = markdown::split_frontmatter(&source);
            Ok((title.unwrap_or_default(), markdown::parse(body)))
        }
    });
    let back = param("repo");
    render! {
        View(style: screen(SURFACE)) {
            Header(title: String::new(), back: back, subtitle: String::new())
            ScrollView(axis: ScrollAxis::Vertical, style: screen(SURFACE)) {
                View(
                    style: computed(move || {
                        column()
                            .padding_left(px(20))
                            .padding_right(px(20))
                            .padding_bottom(px(insets.get().bottom as f32 + 40.0))
                            .gap(px(12))
                    }),
                ) {
                    Text(
                        value: computed(move || doc.get().map(|(title, _)| title).unwrap_or_default()),
                        style: text(28.0, LABEL)
                            .font_weight(FontWeight::Bold)
                            .line_height(1.2)
                            .margin_top(px(-36)),
                    )
                    Status(
                        loading: computed(move || doc.loading()),
                        error: computed(move || doc.error()),
                        empty: computed(move || doc.get().is_some_and(|(_, blocks)| blocks.is_empty())),
                        empty_label: "本文がありません",
                        retry: retry,
                    )
                    ForEach(
                        each: move || {
                            doc.get()
                                .map(|(_, blocks)| {
                                    blocks.into_iter().enumerate().collect::<Vec<_>>()
                                })
                                .unwrap_or_default()
                        },
                        key: |(index, _): &(usize, Block)| *index,
                        children: |entry: ReadSignal<(usize, Block)>| {
                            let (_, block) = entry.get_untracked();
                            render! { BlockView(block: block) }
                        },
                    )
                }
            }
        }
    }
}

#[component]
fn block_view(block: Block) -> Element {
    match block.clone() {
        Block::Heading(level, spans) => {
            let size = match level {
                1 => 24.0,
                2 => 21.0,
                3 => 19.0,
                _ => 17.0,
            };
            render! {
                Text(
                    value: markdown::plain(&spans),
                    style: text(size, LABEL)
                        .font_weight(FontWeight::Bold)
                        .line_height(1.3)
                        .margin_top(px(10)),
                )
            }
        }
        Block::Paragraph(spans) => {
            render! { Prose(spans: spans, color: LABEL) }
        }
        Block::Bullet(depth, spans) => {
            let marker = if depth == 0 { "•" } else { "◦" };
            render! {
                View(
                    style: row()
                        .align_items(AlignItems::FlexStart)
                        .gap(px(8))
                        .padding_left(px(depth as f32 * 18.0)),
                ) {
                    Text(value: marker, style: text(17.0, SECONDARY).line_height(1.5))
                    View(style: column().flex_grow(1.0).flex_shrink(1.0)) {
                        Prose(spans: spans, color: LABEL)
                    }
                }
            }
        }
        Block::Numbered(number, spans) => render! {
            View(style: row().align_items(AlignItems::FlexStart).gap(px(8))) {
                Text(value: format!("{number}."), style: text(17.0, SECONDARY).line_height(1.5))
                View(style: column().flex_grow(1.0).flex_shrink(1.0)) {
                    Prose(spans: spans, color: LABEL)
                }
            }
        },
        Block::Task(done, spans) => render! {
            View(style: row().align_items(AlignItems::FlexStart).gap(px(8))) {
                Text(
                    value: if done { "☑" } else { "☐" },
                    style: text(17.0, if done { TINT } else { SECONDARY }).line_height(1.5),
                )
                View(style: column().flex_grow(1.0).flex_shrink(1.0)) {
                    Prose(
                        spans: spans,
                        color: if done { SECONDARY } else { LABEL },
                    )
                }
            }
        },
        Block::Quote(spans) => render! {
            View(
                style: column().padding_left(px(12)).border_left(
                    Border::new()
                        .width(px(3))
                        .style(BorderStyle::Solid)
                        .color(Color::hex(SEPARATOR)),
                ),
            ) {
                Prose(spans: spans, color: SECONDARY)
            }
        },
        Block::Code(code) => render! {
            ScrollView(
                axis: ScrollAxis::Horizontal,
                style: Css::new()
                    .border_radius(px(10))
                    .overflow(Overflow::Hidden)
                    .background_color(Color::hex(CODE_BACKGROUND)),
            ) {
                Text(
                    value: code,
                    style: text(14.0, LABEL)
                        .font_family("Menlo")
                        .line_height(1.45)
                        .padding(px(12)),
                )
            }
        },
        Block::Rule => render! {
            View(
                style: column()
                    .height(px(1))
                    .margin_top(px(6))
                    .margin_bottom(px(6))
                    .background_color(Color::hex(SEPARATOR)),
            )
        },
    }
}

/// Body text; a block that is wholly bold or code keeps that look.
#[component]
fn prose(spans: Vec<markdown::Span>, color: u32) -> Element {
    let all_bold = !spans.is_empty() && spans.iter().all(|s| s.bold);
    let all_code = !spans.is_empty() && spans.iter().all(|s| s.code);
    let mut style = text(17.0, color).line_height(1.55);
    if all_bold {
        style = style.font_weight(FontWeight::Bold);
    }
    if all_code {
        style = style.font_family("Menlo").font_size(px(15));
    }
    render! { Text(value: markdown::plain(&spans), style: style) }
}
