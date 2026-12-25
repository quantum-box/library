import LibraryKit
import SwiftUI

struct AccountButton: ToolbarContent {
    @Environment(AppModel.self) private var model

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button("アカウントと設定", systemImage: "person.crop.circle") { model.showsAccount = true }
        }
    }
}

struct AccountView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @AppStorage("appearance") private var appearance = Appearance.system
    @State private var me: Me?
    @State private var orgs: [Org] = []
    @State private var orgsError: String?
    @State private var leaving = false
    @State private var cleared = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 12) {
                        Monogram(name: me?.displayName ?? "?")
                        VStack(alignment: .leading, spacing: 2) {
                            Text(me?.displayName ?? "読み込み中").redacted(reason: me == nil ? .placeholder : [])
                            if let username = me?.username, me?.name != nil, username != me?.name {
                                Text(username).font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Section("組織") {
                    ForEach(orgs.isEmpty ? [model.org].compactMap(\.self) : orgs) { org in
                        OrgRow(org: org, current: org.id == model.org?.id) {
                            dismiss()
                            model.show(org)
                        }
                    }
                    if let orgsError, model.online {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(orgsError).font(.footnote).foregroundStyle(.secondary)
                            Button("再読み込み") { Task { await loadOrgs() } }
                        }
                    }
                }
                Section("表示") {
                    Picker("外観", selection: $appearance) {
                        ForEach(Appearance.allCases) { Text($0.name).tag($0) }
                    }
                    .pickerStyle(.segmented)
                }
                Section {
                    LabeledContent("未送信の変更", value: "\(model.unsent.count) 件")
                    if !model.unsent.isEmpty {
                        Button("今すぐ送信") { model.sendDrafts() }.disabled(!model.online)
                    }
                    Button(cleared ? "消去しました" : "オフライン用のデータを消去") {
                        model.clearAnswers()
                        cleared = true
                    }
                    .disabled(cleared)
                } header: {
                    Text("端末のデータ")
                } footer: {
                    Text("開いた内容を端末に残し、オフラインでも読めるようにしています。消去しても未送信の変更は残ります。")
                }
                #if DEBUG
                if let sample = model.sample {
                    Section("サンプル") {
                        Toggle("オフラインを再現", isOn: Binding(
                            get: { sample.offline }, set: { model.setSampleOffline($0) }))
                        Button("ほかの端末での更新を再現") { sample.editElsewhere() }
                        Button("ほかの人の作業を 15 秒後に再現") {
                            Task {
                                try? await Task.sleep(for: .seconds(15))
                                sample.workElsewhere()
                            }
                        }
                    }
                }
                #endif
                Section {
                    Button("ログアウト", role: .destructive) { leaving = true }
                } footer: {
                    Text("バージョン \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")")
                }
            }
            .navigationTitle("アカウントと設定")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完了") { dismiss() } }
            }
            .confirmationDialog("ログアウトしますか?", isPresented: $leaving, titleVisibility: .visible) {
                Button("ログアウト", role: .destructive) {
                    dismiss()
                    Task { await model.signOut() }
                }
            } message: {
                Text(model.unsent.isEmpty
                    ? "端末に残した内容とピン留めも消えます。"
                    : "未送信の変更 \(model.unsent.count) 件は失われます。")
            }
        }
        .task {
            me = try? await model.saved.me()
            if let fresh = try? await model.client.me() { me = fresh }
        }
        .task {
            if let known = try? await model.saved.organizations() { orgs = known }
            await loadOrgs()
        }
    }

    private func loadOrgs() async {
        do {
            orgs = try await model.client.organizations()
            orgsError = nil
        } catch is CancellationError {
        } catch {
            orgsError = "組織の一覧を読み込めませんでした。\(error.localizedDescription)"
        }
    }
}

private struct OrgRow: View {
    @Environment(AppModel.self) private var model
    let org: Org
    let current: Bool
    let open: () -> Void

    var body: some View {
        let unsent = model.unsent.filter { $0.org == org.username }.count
        Button(action: open) {
            HStack(spacing: 12) {
                Monogram(name: org.displayName)
                VStack(alignment: .leading, spacing: 2) {
                    Text(org.displayName).foregroundStyle(Color.primary)
                    if org.displayName != org.username {
                        Text(org.username).font(.footnote).foregroundStyle(Color.secondary)
                    }
                    if unsent > 0 {
                        Text("未送信の変更 \(unsent) 件").font(.footnote).foregroundStyle(.orange)
                    }
                }
                Spacer()
                if current {
                    Image(systemName: "checkmark").fontWeight(.semibold).accessibilityHidden(true)
                }
            }
        }
        .accessibilityAddTraits(current ? .isSelected : [])
    }
}
