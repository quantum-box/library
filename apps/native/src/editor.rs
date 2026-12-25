//! The document screen: a Notion-style block editor.
//!
//! Every block is a native multiline text field. Return starts a new block,
//! a markdown marker typed at the start of a paragraph (`# `, `- `, `[] `,
//! `1. `, `> `, ```` ``` ````, `---`) changes its kind, and the toolbar
//! changes or removes the focused block. Edits are saved through the MCP
//! `update_data` tool a moment after typing stops, with the record version
//! the screen loaded so an edit made elsewhere is reported, not overwritten.

use std::time::Duration;

use whisker::css::{BorderStyle, FontWeight};
use whisker::prelude::*;
use whisker_input::{Input, ReturnKey};
use whisker_safe_area::safe_area_insets;

use crate::api::{self, Document};
use crate::markdown::{self, Block, Kind};
use crate::{
    CODE_BACKGROUND, LABEL, SECONDARY, SEPARATOR, SURFACE, TINT, column,
    hairline, param, row, screen, session, text,
};

/// How long typing has to pause before the document is saved.
const SAVE_DELAY: Duration = Duration::from_millis(1200);

#[derive(Clone, Copy, PartialEq)]
struct EditBlock {
    id: u64,
    kind: RwSignal<Kind>,
    indent: usize,
    text: RwSignal<String>,
}

#[derive(Clone, Debug, PartialEq)]
enum SaveState {
    Saved,
    Pending,
    Saving,
    Failed(String),
}

/// Everything the editor's pieces share, all of it signals so it is `Copy`.
#[derive(Clone, Copy)]
struct Editor {
    org: RwSignal<String>,
    repo: RwSignal<String>,
    id: RwSignal<String>,
    title: RwSignal<String>,
    frontmatter: RwSignal<String>,
    version: RwSignal<String>,
    blocks: RwSignal<Vec<EditBlock>>,
    next_id: RwSignal<u64>,
    /// The block whose field has focus; the toolbar acts on it.
    focused: RwSignal<Option<u64>>,
    /// The block to focus when it mounts (new blocks, changed kinds).
    focus_target: RwSignal<Option<u64>>,
    revision: RwSignal<u64>,
    saved_revision: RwSignal<u64>,
    saving: RwSignal<bool>,
    state: RwSignal<SaveState>,
}

impl Editor {
    fn new(doc: &Document, org: String, repo: String, id: String) -> Self {
        let editor = Self {
            org: signal(org),
            repo: signal(repo),
            id: signal(id),
            title: signal(doc.title.clone()),
            frontmatter: signal(doc.frontmatter.clone()),
            version: signal(doc.version.clone()),
            blocks: signal(Vec::new()),
            next_id: signal(0),
            focused: signal(None),
            focus_target: signal(None),
            revision: signal(0),
            saved_revision: signal(0),
            saving: signal(false),
            state: signal(SaveState::Saved),
        };
        let mut blocks: Vec<EditBlock> = markdown::parse(&doc.body)
            .into_iter()
            .map(|block| editor.make(block))
            .collect();
        if blocks.is_empty() {
            blocks.push(editor.make(Block::new(Kind::Paragraph, "")));
        }
        editor.blocks.set(blocks);
        editor
    }

    fn make(&self, block: Block) -> EditBlock {
        let id = self.next_id.get_untracked();
        self.next_id.set(id + 1);
        EditBlock {
            id,
            kind: signal(block.kind),
            indent: block.indent,
            text: signal(block.text),
        }
    }

    fn index_of(&self, id: u64) -> Option<usize> {
        self.blocks.with_untracked(|blocks| blocks.iter().position(|b| b.id == id))
    }

    fn find(&self, id: u64) -> Option<EditBlock> {
        self.blocks
            .with_untracked(|blocks| blocks.iter().find(|b| b.id == id).copied())
    }

    fn snapshot(&self) -> Vec<Block> {
        self.blocks.with_untracked(|blocks| {
            blocks
                .iter()
                .map(|b| Block {
                    kind: b.kind.get_untracked(),
                    indent: b.indent,
                    text: b.text.get_untracked(),
                })
                .collect()
        })
    }

    fn markdown(&self) -> String {
        markdown::document(
            &self.frontmatter.get_untracked(),
            &self.title.get_untracked(),
            &self.snapshot(),
        )
    }

    /// Inserts a block after `after` (or at the end) and focuses it.
    fn insert_after(&self, after: Option<u64>, block: Block) -> u64 {
        let new = self.make(block);
        let at = after
            .and_then(|id| self.index_of(id))
            .map_or_else(|| self.blocks.with_untracked(Vec::len), |i| i + 1);
        self.blocks.update(|blocks| blocks.insert(at, new));
        self.focus_target.set(Some(new.id));
        new.id
    }

    fn set_kind(&self, id: u64, kind: Kind) {
        let Some(block) = self.find(id) else { return };
        if kind == Kind::Divider {
            block.kind.set(Kind::Divider);
            block.text.set(String::new());
            self.insert_after(Some(id), Block::new(Kind::Paragraph, ""));
        } else {
            block.kind.set(kind);
            self.focus_target.set(Some(id));
        }
        self.changed();
    }

    fn remove(&self, id: u64) {
        let Some(index) = self.index_of(id) else { return };
        self.blocks.update(|blocks| {
            blocks.remove(index);
        });
        let previous = self.blocks.with_untracked(|blocks| {
            blocks.get(index.saturating_sub(1)).map(|b| b.id)
        });
        match previous {
            Some(previous) => {
                self.focus_target.set(Some(previous));
                self.focused.set(Some(previous));
            }
            None => {
                let id = self.insert_after(None, Block::new(Kind::Paragraph, ""));
                self.focused.set(Some(id));
            }
        }
        self.changed();
    }

    /// Return typed in a block: split it, or end the list on an empty item.
    fn split(&self, id: u64, before: String, after: String) {
        let Some(block) = self.find(id) else { return };
        let kind = block.kind.get_untracked();
        if kind.is_list() && before.is_empty() && after.is_empty() {
            block.kind.set(Kind::Paragraph);
            block.text.set(String::new());
            self.focus_target.set(Some(id));
        } else {
            block.text.set(before);
            self.insert_after(
                Some(id),
                Block {
                    kind: kind.next(),
                    indent: if kind.is_list() { block.indent } else { 0 },
                    text: after,
                },
            );
        }
        self.changed();
    }

    fn input(&self, id: u64, new: String) {
        let Some(block) = self.find(id) else { return };
        let kind = block.kind.get_untracked();
        let old = block.text.get_untracked();
        if !matches!(kind, Kind::Code(_)) {
            if let Some((before, after)) = markdown::inserted_newline(&old, &new) {
                self.split(id, before, after);
                return;
            }
        }
        if kind == Kind::Paragraph {
            if let Some((kind, rest)) = markdown::shortcut(&new) {
                block.text.set(rest);
                self.set_kind(id, kind);
                return;
            }
        }
        block.text.set(new);
        self.changed();
    }

    fn changed(&self) {
        self.revision.update(|n| *n += 1);
        if !matches!(self.state.get_untracked(), SaveState::Failed(_)) {
            self.state.set(SaveState::Pending);
        }
        self.schedule_save();
    }

    fn schedule_save(&self) {
        let editor = *self;
        let revision = self.revision.get_untracked();
        whisker::spawn_local(async move {
            whisker::run_blocking(|| std::thread::sleep(SAVE_DELAY)).await;
            // The screen may be gone by now; its own cleanup saved it.
            if editor.revision.try_get_untracked() == Some(revision) {
                editor.save().await;
            }
        });
    }

    async fn save(self) {
        if self.saving.get_untracked() {
            return;
        }
        let revision = self.revision.get_untracked();
        if revision == self.saved_revision.get_untracked() {
            return;
        }
        self.saving.set(true);
        self.state.set(SaveState::Saving);
        let result = api::save_document(
            session(),
            self.org.get_untracked(),
            self.repo.get_untracked(),
            self.id.get_untracked(),
            self.markdown(),
            self.version.get_untracked(),
        )
        .await;
        if self.saving.is_disposed() {
            return;
        }
        self.saving.set(false);
        match result {
            Ok(version) => {
                self.version.set(version);
                self.saved_revision.set(revision);
                if self.revision.get_untracked() == revision {
                    self.state.set(SaveState::Saved);
                } else {
                    self.state.set(SaveState::Pending);
                    self.schedule_save();
                }
            }
            Err(error) => self.state.set(SaveState::Failed(describe(&error))),
        }
    }
}

fn describe(error: &str) -> String {
    let lower = error.to_lowercase();
    if lower.contains("version") || lower.contains("conflict") {
        "ほかの場所で更新されたため保存できませんでした。開き直してください。".into()
    } else {
        format!("保存できませんでした: {error}")
    }
}

// ---- screen -------------------------------------------------------------------

#[component]
pub fn reader() -> Element {
    let session = session();
    let org = param("org");
    let repo = param("repo");
    let id = param("id");
    let retry = signal(0u32);
    let doc = {
        let (org, repo, id) = (org.clone(), repo.clone(), id.clone());
        resource(move || {
            retry.get();
            let (org, repo, id) = (org.clone(), repo.clone(), id.clone());
            async move { api::document(session, org, repo, id).await }
        })
    };
    let back = repo.clone();
    render! {
        View(style: screen(SURFACE)) {
            crate::Header(title: String::new(), back: back, subtitle: String::new())
            crate::Status(
                loading: computed(move || doc.loading()),
                error: computed(move || doc.error()),
                empty: computed(|| false),
                empty_label: "",
                retry: retry,
            )
            ForEach(
                each: move || doc.get().into_iter().collect::<Vec<_>>(),
                key: |doc: &Document| doc.version.clone(),
                children: move |loaded: ReadSignal<Document>| {
                    let loaded = loaded.get_untracked();
                    render! {
                        EditorBody(
                            doc: loaded,
                            org: org.clone(),
                            repo: repo.clone(),
                            id: id.clone(),
                        )
                    }
                },
            )
        }
    }
}

#[component]
fn editor_body(doc: Document, org: String, repo: String, id: String) -> Element {
    let editor = Editor::new(&doc, org.clone(), repo.clone(), id.clone());
    provide_context(editor);
    // Leaving the screen before the delayed save ran: save what is there now.
    on_cleanup(move || {
        let (Some(revision), Some(saved)) = (
            editor.revision.try_get_untracked(),
            editor.saved_revision.try_get_untracked(),
        ) else {
            return;
        };
        if revision == saved {
            return;
        }
        let markdown = editor.markdown();
        let version = editor.version.get_untracked();
        let (org, repo, id) = (
            editor.org.get_untracked(),
            editor.repo.get_untracked(),
            editor.id.get_untracked(),
        );
        let session = session();
        whisker::spawn_local(async move {
            let _ = api::save_document(session, org, repo, id, markdown, version).await;
        });
    });
    let insets = safe_area_insets();
    render! {
        View(style: column().flex_grow(1.0).flex_shrink(1.0).min_height(px(0))) {
            Toolbar {
            }
            ScrollView(axis: ScrollAxis::Vertical, style: screen(SURFACE)) {
                View(
                    style: computed(move || {
                        column()
                            .padding_left(px(20))
                            .padding_right(px(20))
                            // Room to scroll the last block above the keyboard.
                            .padding_bottom(px(insets.get().bottom as f32 + 320.0))
                            .gap(px(4))
                    }),
                ) {
                    Input(
                        text: editor.title,
                        on_input: Callback::new(move |_: String| editor.changed()),
                        placeholder: signal("無題".to_string()),
                        multiline: true,
                        auto_size: true,
                        return_key: ReturnKey::Done,
                        style: text(28.0, LABEL).font_weight(FontWeight::Bold),
                    )
                    SaveStatus {
                    }
                    ForEach(
                        each: move || {
                            editor
                                .blocks
                                .get()
                                .into_iter()
                                .map(|block| (block, block.kind.get()))
                                .collect::<Vec<_>>()
                        },
                        // A new kind mounts a new row, so the field's style follows it.
                        key: |(block, kind): &(EditBlock, Kind)| (block.id, kind.clone()),
                        children: |entry: ReadSignal<(EditBlock, Kind)>| {
                            let (block, kind) = entry.get_untracked();
                            render! { BlockRow(block: block, kind: kind) }
                        },
                    )
                    View(
                        on_tap: move |_| {
                            let last = editor.blocks.with_untracked(|b| b.last().copied());
                            match last {
                                Some(last)
                                    if last.kind.get_untracked() == Kind::Paragraph
                                        && last.text.get_untracked().is_empty() =>
                                {
                                    editor.focus_target.set(None);
                                    editor.focus_target.set(Some(last.id));
                                    editor.blocks.update(|_| {});
                                }
                                _ => {
                                    editor.insert_after(None, Block::new(Kind::Paragraph, ""));
                                }
                            }
                        },
                        style: column().padding((px(14), px(0))),
                    ) {
                        Text(value: "＋ ブロックを追加", style: text(15.0, SECONDARY))
                    }
                }
            }
        }
    }
}

#[component]
fn save_status() -> Element {
    let editor = use_context::<Editor>().expect("Editor is provided by editor_body");
    let label = computed(move || match editor.state.get() {
        SaveState::Saved => "保存済み".to_string(),
        SaveState::Pending => "編集中…".to_string(),
        SaveState::Saving => "保存中…".to_string(),
        SaveState::Failed(error) => error,
    });
    let failed = computed(move || matches!(editor.state.get(), SaveState::Failed(_)));
    render! {
        Text(
            value: label,
            style: computed(move || {
                text(13.0, if failed.get() { crate::DANGER } else { SECONDARY })
                    .margin_bottom(px(8))
            }),
        )
    }
}

/// Block kinds the toolbar offers, with their labels.
fn kinds() -> Vec<(&'static str, Kind)> {
    vec![
        ("本文", Kind::Paragraph),
        ("見出し1", Kind::Heading(1)),
        ("見出し2", Kind::Heading(2)),
        ("見出し3", Kind::Heading(3)),
        ("箇条書き", Kind::Bullet),
        ("番号", Kind::Numbered),
        ("ToDo", Kind::Todo(false)),
        ("引用", Kind::Quote),
        ("コード", Kind::Code(String::new())),
        ("区切り線", Kind::Divider),
    ]
}

/// Kind and delete buttons for the focused block, above the document.
#[component]
fn toolbar() -> Element {
    let editor = use_context::<Editor>().expect("Editor is provided by editor_body");
    let current = computed(move || {
        editor
            .focused
            .get()
            .and_then(|id| editor.find(id))
            .map(|block| block.kind.get())
    });
    render! {
        Show(when: move || editor.focused.get().is_some()) {
            ScrollView(
                axis: ScrollAxis::Horizontal,
                style: Css::new()
                    .background_color(Color::hex(SURFACE))
                    .border_bottom(hairline()),
            ) {
                View(style: row().gap(px(8)).padding((px(8), px(16)))) {
                    ForEach(
                        each: kinds,
                        key: |(label, _): &(&'static str, Kind)| *label,
                        children: move |entry: ReadSignal<(&'static str, Kind)>| {
                            let (label, kind) = entry.get_untracked();
                            let selected = {
                                let kind = kind.clone();
                                computed(move || current.get().is_some_and(|c| same_kind(&c, &kind)))
                            };
                            render! {
                                View(
                                    on_tap: move |_| {
                                        if let Some(id) = editor.focused.get_untracked() {
                                            editor.set_kind(id, kind.clone());
                                        }
                                    },
                                    style: computed(move || {
                                        row()
                                            .padding((px(6), px(12)))
                                            .border_radius(px(14))
                                            .background_color(Color::hex(if selected.get() {
                                                TINT
                                            } else {
                                                CODE_BACKGROUND
                                            }))
                                    }),
                                ) {
                                    Text(
                                        value: label,
                                        style: computed(move || {
                                            text(14.0, if selected.get() { SURFACE } else { LABEL })
                                        }),
                                    )
                                }
                            }
                        },
                    )
                    View(
                        on_tap: move |_| {
                            if let Some(id) = editor.focused.get_untracked() {
                                editor.remove(id);
                            }
                        },
                        style: row()
                            .padding((px(6), px(12)))
                            .border_radius(px(14))
                            .background_color(Color::hex(CODE_BACKGROUND)),
                    ) {
                        Text(value: "削除", style: text(14.0, crate::DANGER))
                    }
                }
            }
        }
    }
}

/// Todo items match regardless of whether they are checked.
fn same_kind(a: &Kind, b: &Kind) -> bool {
    match (a, b) {
        (Kind::Todo(_), Kind::Todo(_)) | (Kind::Code(_), Kind::Code(_)) => true,
        _ => a == b,
    }
}

fn field_style(kind: &Kind) -> Css {
    let base = text(17.0, LABEL).flex_grow(1.0).flex_shrink(1.0).min_width(px(0));
    match kind {
        Kind::Heading(level) => base
            .font_size(px(match level {
                1 => 26.0,
                2 => 22.0,
                _ => 19.0,
            }))
            .font_weight(FontWeight::Bold),
        Kind::Quote => base.color(Color::hex(SECONDARY)),
        Kind::Code(_) => base.font_family("Menlo").font_size(px(14)),
        Kind::Todo(true) => base.color(Color::hex(SECONDARY)),
        _ => base,
    }
}

fn placeholder(kind: &Kind) -> &'static str {
    match kind {
        Kind::Paragraph => "入力するか、# - [] > で書式を選ぶ",
        Kind::Heading(_) => "見出し",
        Kind::Quote => "引用",
        Kind::Code(_) => "コード",
        _ => "",
    }
}

/// The text field of one block.
#[component]
fn block_field(block: EditBlock) -> Element {
    let editor = use_context::<Editor>().expect("Editor is provided by editor_body");
    let id = block.id;
    // A row is rebuilt when its kind changes, so reading it once is enough.
    let kind = block.kind.get_untracked();
    let auto_focus = editor.focus_target.get_untracked() == Some(id);
    let code = matches!(kind, Kind::Code(_));
    render! {
        Input(
            value: block.text,
            on_input: Callback::new(move |new: String| editor.input(id, new)),
            on_focus: Callback::new(move |_: ()| editor.focused.set(Some(id))),
            placeholder: signal(placeholder(&kind).to_string()),
            multiline: true,
            auto_size: true,
            auto_focus: auto_focus,
            autocorrect: !code,
            spell_check: !code,
            style: field_style(&kind),
        )
    }
}

#[component]
fn block_row(block: EditBlock, kind: Kind) -> Element {
    let editor = use_context::<Editor>().expect("Editor is provided by editor_body");
    let id = block.id;
    if kind == Kind::Divider {
        return render! {
            View(
                on_tap: move |_| editor.focused.set(Some(id)),
                style: computed(move || {
                    column()
                        .padding((px(12), px(0)))
                        .background_color(Color::hex(if editor.focused.get() == Some(id) {
                            CODE_BACKGROUND
                        } else {
                            SURFACE
                        }))
                }),
            ) {
                View(style: column().height(px(1)).background_color(Color::hex(SEPARATOR)))
            }
        };
    }
    let number = computed(move || {
        editor.blocks.with(|blocks| {
            let index = blocks.iter().position(|b| b.id == id).unwrap_or(0);
            let run = blocks[..index]
                .iter()
                .rev()
                .take_while(|b| b.kind.get() == Kind::Numbered)
                .count();
            format!("{}.", run + 1)
        })
    });
    let marker: Option<Signal<String>> = match &kind {
        Kind::Bullet => Some(signal("•".to_string()).into()),
        Kind::Numbered => Some(number.into()),
        _ => None,
    };
    let indent = block.indent as f32 * 9.0;
    let body = match &kind {
        Kind::Todo(done) => {
            let done = *done;
            render! {
                View(style: row().align_items(AlignItems::FlexStart).gap(px(8))) {
                    View(
                        on_tap: move |_| editor.set_kind(id, Kind::Todo(!done)),
                        style: column().padding_top(px(6)),
                    ) {
                        Text(
                            value: if done { "☑" } else { "☐" },
                            style: text(19.0, if done { TINT } else { SECONDARY }),
                        )
                    }
                    BlockField(block: block)
                }
            }
        }
        Kind::Quote => render! {
            View(
                style: row().align_items(AlignItems::Stretch).border_left(
                    Border::new()
                        .width(px(3))
                        .style(BorderStyle::Solid)
                        .color(Color::hex(SEPARATOR)),
                ).padding_left(px(12)),
            ) {
                BlockField(block: block)
            }
        },
        Kind::Code(_) => render! {
            View(
                style: row()
                    .padding(px(10))
                    .border_radius(px(10))
                    .background_color(Color::hex(CODE_BACKGROUND)),
            ) {
                BlockField(block: block)
            }
        },
        _ => match marker {
            Some(marker) => render! {
                View(style: row().align_items(AlignItems::FlexStart).gap(px(8))) {
                    Text(value: marker, style: text(17.0, SECONDARY).padding_top(px(8)))
                    BlockField(block: block)
                }
            },
            None => render! { BlockField(block: block) },
        },
    };
    render! {
        View(
            style: column()
                .padding_left(px(indent))
                .margin_top(px(if matches!(kind, Kind::Heading(_)) { 10 } else { 0 })),
        ) {
            { body }
        }
    }
}
