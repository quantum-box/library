import AuthenticationServices
import LibraryKit
import SwiftUI

@main
struct LibraryApp: App {
    @State private var model = AppModel()
    @AppStorage("appearance") private var appearance = Appearance.system
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(appearance.scheme)
        }
        .onChange(of: phase, initial: true) {
            model.active = phase == .active
            if phase == .active { model.sendDrafts() }
        }
    }
}

enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark

    var id: Self { self }

    var name: String {
        switch self {
        case .system: "自動"
        case .light: "ライト"
        case .dark: "ダーク"
        }
    }

    var scheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        #if DEBUG
        if ProcessInfo.processInfo.environment["LIBRARY_EDITOR_SAMPLE"] != nil {
            NavigationStack { BlockEditor(editor: .sample(client: model.client)) }
        } else { signedInOrOut }
        #else
        signedInOrOut
        #endif
    }

    @ViewBuilder private var signedInOrOut: some View {
        if model.signedIn {
            BrowserView().task { await model.loadMe() }
        } else {
            SignInView()
        }
    }
}

struct SignInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var authentication

    var body: some View {
        VStack(spacing: 20) {
            Spacer()
            Image(systemName: "books.vertical.fill")
                .font(.system(size: 64))
                .foregroundStyle(.tint)
                .accessibilityHidden(true)
            Text("Library")
                .font(.largeTitle.bold())
            Text("GitHub のようにデータを持ち、\nNotion のように編集する")
                .font(.callout)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Spacer()
            if !model.unsent.isEmpty {
                Text("未送信の変更が \(model.unsent.count) 件あります。同じアカウントでログインすると送信します。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            if let error = model.signInError {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
            }
            Button {
                Task { await model.signIn(using: authentication) }
            } label: {
                Group {
                    if model.signingIn {
                        ProgressView()
                    } else {
                        Text("Tachyon でログイン")
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 34)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(model.signingIn)
            #if DEBUG
            Button("サンプルデータで試す") { model.trySample() }
                .disabled(model.signingIn)
            #endif
        }
        .frame(maxWidth: 480)
        .padding(24)
    }
}
