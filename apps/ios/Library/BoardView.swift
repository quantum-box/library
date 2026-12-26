import LibraryKit
import SwiftUI
import UniformTypeIdentifiers

/// A view of a repository's records: a kanban board with one column per option
/// of a select property, or the records one below the other.
struct BoardView: View {
    @Environment(AppModel.self) private var model
    let board: BoardModel
    let query: String
    let delete: (DataSummary) -> Void

    @State private var focused: String?
    @State private var composing: String?
    @State private var moved = 0

    var body: some View {
        Group {
            if !board.loaded, let error = board.error {
                LoadFailure(message: error) { await board.refresh(all: true) }
            } else if !board.loaded {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if board.layout != .board {
                records
            } else if board.group == nil {
                ContentUnavailableView(
                    "ボードにできません", systemImage: "rectangle.split.3x1",
                    description: Text("Web 版で「ステータス」などの選択プロパティを追加すると、列に分けて表示できます。"))
            } else {
                columns
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) { BoardFilterBar(board: board) }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                if let move = board.lastMove { UndoBar(move: move) { withAnimation { board.undo() } } }
                if board.loaded, board.error != nil, model.online {
                    StaleBar(text: "最新の内容を読み込めませんでした") { await board.refresh(all: true) }
                }
                if board.loaded, !board.settled, board.searching, model.online {
                    HStack(spacing: 8) {
                        ProgressView()
                        Text(query.isEmpty ? "カードを読み込んでいます" : "検索しています")
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(8)
                    .background(.bar)
                } else if board.pages == nil, board.total > RecordReader.maximum {
                    Text("更新が新しい \(RecordReader.maximum) 件から表示しています（全 \(board.total) 件）")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(8)
                        .background(.bar)
                }
            }
        }
        .animation(.default, value: board.lastMove)
        .onChange(of: query, initial: true) { board.search(query) }
        .sensoryFeedback(.impact(weight: .light), trigger: moved)
        // While hidden, offline or in the background there is nothing to follow.
        .task(id: model.active && model.online) {
            guard model.active else { return }
            await board.follow()
        }
        .task(id: board.lastMove) {
            guard board.lastMove != nil else { return }
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { board.lastMove = nil }
        }
        .alert(board.notice ?? "", isPresented: Binding(
            get: { board.notice != nil }, set: { if !$0 { board.notice = nil } })) {}
    }

    private var columns: some View {
        let columns = board.columns(matching: query)
        return GeometryReader { screen in
            // The neighbours show at the edges, as a hint and as drop targets.
            let width = min(max(232, screen.size.width * 0.82), 322)
            let margin = screen.size.width > 700 ? 16 : (screen.size.width - width) / 2
            ScrollView(.horizontal) {
                HStack(alignment: .top, spacing: 12) {
                    ForEach(columns) { column in
                        ColumnView(
                            board: board, column: column, all: columns, composing: $composing,
                            move: move, reveal: { reveal(column.id) }, delete: delete)
                            .frame(width: width)
                    }
                }
                .scrollTargetLayout()
                .frame(maxHeight: .infinity, alignment: .top)
            }
            .contentMargins(.horizontal, margin, for: .scrollContent)
            .contentMargins(.vertical, 8, for: .scrollContent)
            .scrollTargetBehavior(.viewAligned)
            .scrollIndicators(.hidden)
            .scrollPosition(id: $focused, anchor: .center)
        }
        .overlay {
            if board.settled, columns.allSatisfy({ $0.total == 0 }), board.creating.isEmpty, !query.isEmpty || board.settings.filters || board.view != nil {
                nothing
            }
        }
    }

    private var records: some View {
        let list = board.list(matching: query)
        return ScrollView {
            LazyVStack(spacing: 8) {
                ForEach(list.rows) { row in
                    CardView(board: board, row: row, option: board.option(of: row), move: move, delete: delete)
                }
                if list.hasMore { MoreButton(board: board, column: list) }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .background(Color(.systemGroupedBackground))
        .refreshable { await board.refresh(all: true) }
        .overlay { if board.settled, list.total == 0 { nothing } }
    }

    private var nothing: some View {
        ContentUnavailableView {
            Label("該当するドキュメントがありません", systemImage: "line.3.horizontal.decrease.circle")
        } actions: {
            if board.settings.filters { Button("絞り込みを解除") { board.settings.clearFilters() } }
        }
        .allowsHitTesting(board.settings.filters)
    }

    private func reveal(_ id: String) { withAnimation { focused = id } }

    private func move(_ id: String, _ option: String?) {
        withAnimation(.snappy) { board.move(id, to: option) }
        moved += 1
    }
}

private struct UndoBar: View {
    let move: BoardModel.Move
    let undo: () -> Void

    var body: some View {
        HStack {
            Text("「\(move.title)」を「\(move.to.chosen.first ?? "未設定")」へ移動しました").lineLimit(2)
            Spacer()
            Button("元に戻す", action: undo).bold()
        }
        .font(.footnote)
        .padding(.vertical, 10)
        .padding(.horizontal, 16)
        .background(.bar)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

/// The filters a task list needs most, one tap away.
private struct BoardFilterBar: View {
    @Bindable var board: BoardModel

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ViewChip(board: board)
                if board.schema.owner?.kind == .member {
                    chip("自分", "person", on: board.settings.mine) { board.settings.mine.toggle() }
                }
                if board.schema.due != nil {
                    ForEach(BoardSettings.Due.allCases) { due in
                        chip(due.name, due == .overdue ? "exclamationmark.circle" : "calendar", on: board.settings.due == due) {
                            board.settings.due = board.settings.due == due ? nil : due
                        }
                    }
                }
                ForEach(board.schema.properties.filter { [.select, .multiselect, .member].contains($0.kind) && !$0.options.isEmpty }) {
                    options($0)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .scrollIndicators(.hidden)
        .background(.bar)
    }

    private func chip(_ text: String, _ symbol: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button { withAnimation(.snappy) { action() } } label: { ChipLabel(text: text, symbol: symbol, on: on) }
            .buttonStyle(.plain)
            .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func options(_ property: RecordProperty) -> some View {
        let wanted = board.settings.options[property.id] ?? []
        func binding(_ id: String) -> Binding<Bool> {
            Binding(get: { wanted.contains(id) }, set: { on in
                var next = wanted
                if on { next.insert(id) } else { next.remove(id) }
                board.settings.options[property.id] = next.isEmpty ? nil : next
            })
        }
        let first = property.options.first { wanted.contains($0.id) }?.name ?? "未設定"
        return Menu {
            ForEach(property.options) { Toggle($0.name, isOn: binding($0.id)) }
            Toggle("未設定", isOn: binding(""))
            if !wanted.isEmpty {
                Button("解除", systemImage: "xmark") { board.settings.options[property.id] = nil }
            }
        } label: {
            ChipLabel(
                text: wanted.isEmpty ? property.name : wanted.count == 1 ? first : "\(first) 他\(wanted.count - 1)",
                symbol: "chevron.down", on: !wanted.isEmpty)
        }
        .menuActionDismissBehavior(.disabled)
    }
}

/// The repository's views, as its editors and this device added them.
struct ViewPicker: View {
    @Bindable var board: BoardModel

    var body: some View {
        Picker("ビュー", selection: Binding(
            // A view removed meanwhile shows the documents.
            get: { board.layout == .documents ? nil : board.settings.view }, set: { board.settings.view = $0 })
        ) {
            Label("すべて", systemImage: "list.bullet").tag(String?.none)
            ForEach(board.views.filter { $0.layout != nil }) {
                Label($0.definition.name, systemImage: $0.symbol).tag(Optional($0.id))
            }
            if board.settings.hasOwnBoard {
                Label("ボード（この端末だけ）", systemImage: "rectangle.split.3x1").tag(Optional(BoardSettings.ownBoard))
            }
        }
        .pickerStyle(.inline)
        let others = board.views.filter { $0.layout == nil }
        if !others.isEmpty {
            Section("PC 版で開けるビュー") {
                ForEach(others) { Button($0.definition.name, systemImage: $0.symbol) {}.disabled(true) }
            }
        }
        Section {
            if board.settings.hasOwnBoard {
                Button("この端末のボードを削除", systemImage: "minus.circle", role: .destructive) { board.settings.removeOwnBoard() }
            } else {
                Button("この端末にボードを追加", systemImage: "plus") { board.settings.addOwnBoard() }
            }
        }
    }
}

/// Names the view on screen and leads to the others.
struct ViewChip: View {
    let board: BoardModel

    var body: some View {
        let own = board.settings.view == BoardSettings.ownBoard
        Menu { ViewPicker(board: board) } label: {
            ChipLabel(
                text: board.view?.definition.name ?? (own ? "ボード" : "すべて"),
                symbol: board.view?.symbol ?? (own ? "rectangle.split.3x1" : "list.bullet"), on: board.layout != .documents)
        }
        .accessibilityLabel("ビュー、\(board.view?.definition.name ?? (own ? "ボード" : "すべて"))")
    }
}

private struct ChipLabel: View {
    let text: String
    let symbol: String
    let on: Bool

    var body: some View {
        Label(text, systemImage: symbol)
            .font(.subheadline)
            .lineLimit(1)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .foregroundStyle(on ? Color.white : Color.primary)
            .background(on ? Color.accentColor : Color(.tertiarySystemFill), in: .capsule)
    }
}

private struct ColumnView: View {
    @Environment(AppModel.self) private var model
    let board: BoardModel
    let column: BoardColumn
    let all: [BoardColumn]
    @Binding var composing: String?
    let move: (String, String?) -> Void
    let reveal: () -> Void
    let delete: (DataSummary) -> Void

    @State private var targeted = false
    @State private var title = ""
    @State private var added = Date.distantPast
    @FocusState private var typing: Bool

    private var color: Color {
        guard let option = column.option, let group = board.group else { return Color(tone: Tone.none) }
        return Color(tone: Tone.color(option, in: group.options))
    }

    var body: some View {
        let creating = board.creating.filter { $0.option == column.option?.id }
        VStack(spacing: 0) {
            header
            if composing == column.id { composer.padding([.horizontal, .bottom], 8) }
            ScrollView {
                LazyVStack(spacing: 8) {
                    ForEach(creating) { card in
                        NewCardView(board: board, card: card)
                    }
                    ForEach(column.rows) { row in
                        CardView(board: board, row: row, option: column.option?.id, move: move, delete: delete)
                    }
                    if column.hasMore {
                        MoreButton(board: board, column: column)
                    } else if column.rows.isEmpty, creating.isEmpty, composing != column.id {
                        Text(targeted ? "ここに移動" : board.settled ? "カードはありません" : board.searching ? "読み込み中" : "まだ読み込んでいません")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, minHeight: 72)
                    }
                }
                .padding([.horizontal, .bottom], 8)
            }
            .refreshable { await board.refresh(all: true) }
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(color.opacity(targeted ? 0.24 : 0.1), in: .rect(cornerRadius: 14))
        .contentShape(.rect)
        .dropDestination(for: CardDrag.self) { cards, _ in
            guard board.editable, let id = cards.first?.card, board.rows.contains(where: { $0.id == id }) else { return false }
            move(id, column.option?.id)
            return true
        } isTargeted: { targeted = $0 }
        // Holding a card over a neighbour brings it into view.
        .task(id: targeted) {
            guard targeted else { return }
            try? await Task.sleep(for: .milliseconds(800))
            if !Task.isCancelled { reveal() }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(board.settled ? "\(column.name)、\(column.total) 件" : column.name)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Circle().fill(color).frame(width: 9, height: 9).accessibilityHidden(true)
            Text(column.name).font(.subheadline.bold()).lineLimit(1)
            if board.settled {
                Text("\(column.total)").font(.footnote).foregroundStyle(.secondary).monospacedDigit()
            }
            Spacer()
            if board.editable {
                Button("\(column.name)にカードを追加", systemImage: "plus") { composing = column.id }
                .labelStyle(.iconOnly)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(.rect)
                .disabled(!model.online)
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 4)
        .frame(minHeight: 44)
    }

    /// Stays open after a card, for writing down several.
    private var composer: some View {
        // With a vertical axis, return adds a line instead of ending the typing.
        TextField("タイトルを入力して改行", text: $title, axis: .vertical)
            .focused($typing)
            .submitLabel(.done)
            .onSubmit(add)
            .onChange(of: title) { if title.contains("\n") { add() } }
            .onChange(of: typing) { before, _ in
                guard before else { return }
                if added.timeIntervalSinceNow > -0.5 {
                    // Return ended the typing, but the next card may follow.
                    typing = true
                } else if title.trimmingCharacters(in: .whitespaces).isEmpty {
                    composing = nil
                }
            }
            .onAppear { typing = true }
            .cardStyle()
    }

    private func add() {
        let name = title.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
        guard model.online || name.isEmpty else {
            // What was typed stays until it can be sent.
            title = name
            board.notice = "オフラインのため、カードを作成できません。"
            return
        }
        title = ""
        if name.isEmpty {
            // One return can arrive as a new line and as a submit.
            if added.timeIntervalSinceNow < -0.5 { composing = nil }
        } else {
            added = Date()
            withAnimation { board.create(name, in: column.option?.id) }
        }
    }
}

/// Reads the next cards of a column.
private struct MoreButton: View {
    @Environment(AppModel.self) private var model
    let board: BoardModel
    let column: BoardColumn

    var body: some View {
        let loading = board.extending.contains(column.id)
        Button { Task { await board.showMore(column.id) } } label: {
            HStack(spacing: 8) {
                if loading { ProgressView() }
                Text(loading ? "読み込み中" : "もっと見る（残り \(column.total - column.rows.count) 件）")
            }
            .font(.subheadline)
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.borderless)
        .disabled(loading || !model.online)
    }
}

/// A card not made yet, or one that could not be.
private struct NewCardView: View {
    let board: BoardModel
    let card: BoardModel.NewCard

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(card.title).frame(maxWidth: .infinity, alignment: .leading)
                if card.failure == nil { ProgressView().accessibilityLabel("作成中") }
            }
            if let failure = card.failure {
                Label(failure, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(.red)
                HStack(spacing: 20) {
                    Button("再試行") { board.retry(card) }.bold()
                    Button("取り消す") { withAnimation { board.drop(card) } }
                }
                .font(.subheadline)
                .buttonStyle(.borderless)
            }
        }
        .cardStyle()
    }
}

/// A card being dragged. Not text, which a text field would take in.
private struct CardDrag: Codable, Transferable {
    let card: String

    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: UTType(exportedAs: "com.quantumbox.library.card"))
    }
}

private struct CardView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var textSize
    let board: BoardModel
    let row: RecordRow
    let option: String?
    let move: (String, String?) -> Void
    let delete: (DataSummary) -> Void

    private var groupOptions: [RecordProperty.Option] { board.group?.options ?? [] }

    var body: some View {
        Button {
            model.path.append(.document(org: board.org, repo: board.repo, row.summary))
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                if !board.compact, let parent {
                    Text(parent).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                HStack(alignment: .top) {
                    Text(row.summary.displayTitle)
                        .lineLimit(3)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    switch board.sync(row) {
                    case .saving: badge("arrow.triangle.2.circlepath", "保存中")
                    case .waiting: badge("icloud.slash", "未送信")
                    case .stuck: badge("exclamationmark.triangle.fill", "変更を保存できていません", .orange)
                    case nil: EmptyView()
                    }
                }
                .padding(.trailing, board.editable ? 28 : 0)
                if !board.compact { details }
            }
            .cardStyle()
        }
        .buttonStyle(.plain)
        .overlay(alignment: .topTrailing) {
            if board.editable {
                Menu { actions } label: {
                    Image(systemName: "ellipsis")
                        .foregroundStyle(.secondary)
                        .frame(width: 44, height: 40)
                        .contentShape(.rect)
                }
                .accessibilityLabel("\(row.summary.displayTitle)の操作")
            }
        }
        .contentShape(.dragPreview, .rect(cornerRadius: 10))
        .contentShape(.contextMenuPreview, .rect(cornerRadius: 10))
        .contextMenu { actions }
        .modifier(Dragged(id: board.editable && board.layout == .board ? row.id : nil))
        .accessibilityActions {
            if board.editable, board.group != nil {
                ForEach(groupOptions.filter { $0.id != option }) { target in
                    Button("\(target.name)へ移動") { move(row.id, target.id) }
                }
            }
        }
    }

    private func badge(_ symbol: String, _ label: String, _ color: Color = .secondary) -> some View {
        Image(systemName: symbol).font(.caption).foregroundStyle(color).accessibilityLabel(label)
    }

    private var parent: String? {
        guard let property = board.schema.parent, case .list(let ids) = row.values[property.id] else { return nil }
        return ids.first.flatMap(board.title)
    }

    @ViewBuilder private var details: some View {
        // On a board the column says it already.
        let grouped = board.layout == .board ? board.group?.id : nil
        let status = board.schema.status.flatMap { $0.id == grouped ? nil : $0 }.map { board.property($0, of: row) }
        let priority = board.schema.priority.flatMap { $0.id == grouped ? nil : $0 }.map { board.property($0, of: row) }
        let labels = board.schema.labels.map { board.property($0, of: row) }
        let due = board.schema.due.map { board.property($0, of: row) }
        let owner = board.schema.owner.map { board.property($0, of: row) }
        let tags = tags(status) + tags(priority) + tags(labels)
        if !tags.isEmpty {
            HStack(spacing: 4) {
                ForEach(Array(tags.prefix(3).enumerated()), id: \.offset) { _, tag in
                    Text(tag.name)
                        .font(.caption2)
                        .lineLimit(1)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(Color(tone: tag.color).opacity(0.18), in: .capsule)
                }
                if tags.count > 3 { Text("+\(tags.count - 3)").font(.caption2).foregroundStyle(.secondary) }
            }
        }
        if due?.value ?? .empty != .empty || owner?.value ?? .empty != .empty {
            // Large text needs a line for each.
            let layout = textSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout())
            layout {
                if let due, due.value != .empty { DueLabel(text: day(due), late: late(due)) }
                if !textSize.isAccessibilitySize { Spacer(minLength: 8) }
                if let owner, owner.value != .empty {
                    Label(owner.summary, systemImage: "person.crop.circle").lineLimit(1).foregroundStyle(.secondary)
                }
            }
            .font(.caption)
        }
    }

    private func tags(_ property: RecordProperty?) -> [(name: String, color: UInt32)] {
        guard let property else { return [] }
        let ids: [String] = switch property.value {
        case .text(let id): [id]
        case .list(let ids): ids
        default: []
        }
        return property.options.filter { ids.contains($0.id) }.map { ($0.name, Tone.color($0, in: property.options)) }
    }

    private func late(_ due: RecordProperty) -> Bool {
        let context = board.context
        guard let day = context.day(due.value) else { return false }
        return day < context.day(context.now) && !board.schema.isDone(row)
    }

    private func day(_ due: RecordProperty) -> String {
        guard case .text(let text) = due.value, let date = RecordProperty.date(text) else { return due.summary }
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return "今日" }
        if calendar.isDateInTomorrow(date) { return "明日" }
        if calendar.isDateInYesterday(date) { return "昨日" }
        let thisYear = calendar.isDate(date, equalTo: Date(), toGranularity: .year)
        return date.formatted(thisYear ? .dateTime.month().day() : .dateTime.year().month().day())
    }

    @ViewBuilder private var actions: some View {
        if board.editable {
            if let group = board.group {
                Menu(board.layout == .board ? "移動" : group.name, systemImage: "arrow.right.square") {
                    Picker("移動", selection: Binding(get: { option ?? "" }, set: { move(row.id, $0.isEmpty ? nil : $0) })) {
                        ForEach(groupOptions) { Text($0.name).tag($0.id) }
                        Text("未設定").tag("")
                    }
                }
            }
            if let owner = board.schema.owner.map({ board.property($0, of: row) }), owner.editable, owner.kind == .member {
                Menu("担当", systemImage: "person") {
                    Picker("担当", selection: choice(owner)) {
                        ForEach(owner.options) { Text($0.name).tag($0.id) }
                        Text("未設定").tag("")
                    }
                }
            }
            if let priority = board.schema.priority.map({ board.property($0, of: row) }), priority.id != board.group?.id {
                Menu(priority.name, systemImage: "flag") {
                    Picker(priority.name, selection: choice(priority)) {
                        ForEach(priority.options) { Text($0.name).tag($0.id) }
                        Text("未設定").tag("")
                    }
                }
            }
            if let due = board.schema.due.map({ board.property($0, of: row) }) {
                Menu(due.name, systemImage: "calendar") {
                    Button("今日") { set(due, days: 0) }
                    Button("明日") { set(due, days: 1) }
                    Button("1 週間後") { set(due, days: 7) }
                    if due.value != .empty { Button("消去", systemImage: "xmark") { set(due, .empty) } }
                }
            }
        }
        Section {
            PinButton(org: board.org, repo: board.repo, document: row.summary)
            if let url = row.url.flatMap(URL.init(string:)) { ShareLink("リンクを共有", item: url) }
        }
        if board.editable {
            Button("削除", systemImage: "trash", role: .destructive) { delete(row.summary) }.disabled(!model.online)
        }
    }

    private func choice(_ property: RecordProperty) -> Binding<String> {
        Binding(
            get: { if case .text(let id) = property.value { id } else { "" } },
            set: { set(property, $0.isEmpty ? .empty : .text($0)) })
    }

    private func set(_ property: RecordProperty, _ value: RecordProperty.Value) {
        var property = property
        property.value = value
        withAnimation(.snappy) { board.set(property, on: row.id) }
    }

    private func set(_ due: RecordProperty, days: Int) {
        set(due, .text(RecordProperty.dueText(days: days, includesTime: due.includesTime)))
    }
}

private struct DueLabel: View {
    let text: String
    let late: Bool

    var body: some View {
        Label(text, systemImage: late ? "exclamationmark.circle.fill" : "calendar")
            .foregroundStyle(late ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
            .lineLimit(1)
            .accessibilityLabel(late ? "期限切れ、\(text)" : "期限、\(text)")
    }
}

private struct Dragged: ViewModifier {
    let id: String?

    func body(content: Content) -> some View {
        if let id { content.draggable(CardDrag(card: id)) } else { content }
    }
}

private extension View {
    func cardStyle() -> some View {
        padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(.secondarySystemGroupedBackground), in: .rect(cornerRadius: 10))
            .contentShape(.rect(cornerRadius: 10))
    }
}

extension Color {
    init(tone: UInt32) {
        self.init(
            red: Double(tone >> 16 & 0xff) / 255, green: Double(tone >> 8 & 0xff) / 255, blue: Double(tone & 0xff) / 255)
    }
}

/// How the cards are grouped, ordered and drawn.
struct BoardOptions: View {
    @Bindable var board: BoardModel

    var body: some View {
        if board.layout == .board, board.group != nil {
            Picker("列の分け方", systemImage: "rectangle.split.3x1", selection: Binding(
                get: { board.group?.id ?? "" }, set: { board.settings.group = $0 })
            ) {
                ForEach(board.schema.groups) { Text($0.name).tag($0.id) }
            }
            .pickerStyle(.menu)
        }
        Picker("並べ替え", systemImage: "arrow.up.arrow.down", selection: Binding(
            get: { board.sort }, set: { board.settings.sort = $0 })
        ) {
            Text("新しい順").tag(BoardSort.newest)
            Text("更新順").tag(BoardSort.updated(descending: true))
            Text("タイトル順").tag(BoardSort.title(descending: false))
            ForEach(sorts, id: \.sort) { Text($0.name).tag($0.sort) }
        }
        .pickerStyle(.menu)
        Toggle("タイトルだけ表示", systemImage: "rectangle.compress.vertical", isOn: Binding(
            get: { board.compact }, set: { board.settings.compact = $0 }))
        if board.layout == .board {
            Toggle("空の列も表示", systemImage: "rectangle.dashed", isOn: Binding(
                get: { board.showsEmpty }, set: { board.settings.showsEmpty = $0 }))
        }
        if board.settings.filters {
            Button("絞り込みを解除", systemImage: "line.3.horizontal.decrease.circle") { board.settings.clearFilters() }
        }
    }

    private var sorts: [(name: String, sort: BoardSort)] {
        var sorts: [(String, BoardSort)] = []
        if let due = board.schema.due { sorts.append(("\(due.name)が近い順", .property(due.id, descending: false))) }
        if let priority = board.schema.priority { sorts.append(("\(priority.name)順", .property(priority.id, descending: false))) }
        // A shared view may order by something else.
        switch board.sort {
        case .created(descending: false): sorts.append(("古い順", board.sort))
        case .updated(descending: false): sorts.append(("更新が古い順", board.sort))
        case .title(descending: true): sorts.append(("タイトルの逆順", board.sort))
        default: break
        }
        if case .property(let id, let descending) = board.sort, !sorts.contains(where: { $0.1 == board.sort }),
           let property = board.schema.property(id) {
            sorts.append(("\(property.name)順", .property(id, descending: descending)))
        }
        return sorts
    }
}
