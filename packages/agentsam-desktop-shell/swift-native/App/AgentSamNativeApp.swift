import AgentSamAppleCore
import SwiftUI

@main
struct AgentSamNativeApp: App {
    @StateObject private var model = WorkspaceModel()
    var body: some Scene {
        WindowGroup {
            RootView(model: model)
        }
        #if os(macOS)
        .defaultSize(width: 1080, height: 740)
        .commands {
            SidebarCommands()
            CommandGroup(after: .sidebar) {
                Button("Refresh") { Task { await model.refresh() } }
                    .keyboardShortcut("r", modifiers: [.command])
                    .disabled(!model.signedIn || model.refreshing)
            }
        }
        #endif
        #if os(macOS)
        Settings {
            AccountView(model: model).frame(width: 440, height: 260)
        }
        #endif
    }
}

private enum WorkspaceSection: String, CaseIterable, Identifiable {
    case sessions = "Chats", devices = "Devices", terminals = "Terminals", native = "On This Device", approvals = "Approvals", connections = "Connections"
    var id: Self { self }
    var icon: String {
        switch self {
        case .sessions: return "bubble.left.and.bubble.right"
        case .devices: return "desktopcomputer"
        case .terminals: return "terminal"
        case .native: return "shield.lefthalf.filled"
        case .approvals: return "checkmark.shield"
        case .connections: return "link"
        }
    }
    var shortcut: KeyEquivalent {
        switch self {
        case .sessions: return "1"
        case .devices: return "2"
        case .terminals: return "3"
        case .native: return "4"
        case .approvals: return "5"
        case .connections: return "6"
        }
    }
}

private func readable(_ raw: String) -> String {
    switch raw.lowercased() {
    case "macos", "darwin": return "macOS"
    case "linux": return "Linux"
    case "windows": return "Windows"
    default: return raw.replacingOccurrences(of: "_", with: " ").capitalized
    }
}

struct RootView: View {
    @ObservedObject var model: WorkspaceModel
    @AppStorage("agentsam.installation.origin") private var installation = ""
    @Environment(\.scenePhase) private var scenePhase
    @State private var host = ""
    @State private var loginAvailability: [String: Bool]?
    @State private var checkingLogin = false
    @State private var selection: WorkspaceSection? = .sessions

    var body: some View {
        Group {
            if model.signedIn { workspace } else { signIn }
        }
        .animation(.smooth, value: model.signedIn)
        .onOpenURL { url in
            if url.scheme == "agentsam-native-preview", url.host == "workspace", url.path == "/approvals" {
                selection = .approvals
            }
        }
        .task {
            host = installation
            await model.restore(origin: installation)
        }
        // Each foreground entry re-resolves the same server-owned session
        // and runtime inventory. No execution or termination on app close.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                if model.signedIn { await model.refresh() }
                do { try await Task.sleep(for: .seconds(30)) }
                catch { return }
            }
        }
    }

    private var address: String {
        let trimmed = host.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty || trimmed.contains("://") ? trimmed : "https://" + trimmed
    }

    private func loadLoginAvailability() async {
        loginAvailability = nil
        guard let origin = try? StudioOrigin(address), !address.isEmpty else { checkingLogin = false; return }
        checkingLogin = true
        defer { if !Task.isCancelled { checkingLogin = false } }
        do {
            try await Task.sleep(for: .milliseconds(450))
            let config = try await StudioClient(origin: origin).publicConfig()
            guard !Task.isCancelled, (try? StudioOrigin(address)) == origin else { return }
            if let providers = config.native_oauth_providers {
                let advertised = Dictionary(uniqueKeysWithValues: providers.map { ($0.id, $0.available) })
                loginAvailability = Dictionary(uniqueKeysWithValues: StudioLoginProvider.allCases.map { ($0.rawValue, advertised[$0.rawValue] == true) })
            }
        } catch { /* Older or offline host: keep explicit sign-in choices, readiness unknown. */ }
    }

    private var signIn: some View {
        ScrollView {
            VStack(spacing: 28) {
                VStack(spacing: 12) {
                    Image(systemName: "diamond.fill")
                        .font(.system(size: 52, weight: .semibold))
                        .foregroundStyle(.tint)
                        .accessibilityHidden(true)
                    Text("AgentSam").font(.largeTitle.bold())
                    Text("Your chats, devices and terminals.")
                        .foregroundStyle(.secondary)
                }
                TextField("Server address", text: $host, prompt: Text("Server address"))
                    .textFieldStyle(.roundedBorder)
                    .controlSize(.large)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    #endif
                VStack(spacing: 10) {
                    ForEach(StudioLoginProvider.allCases) { provider in
                        Button {
                            Task {
                                // Persist only the selected origin, never a token.
                                if let origin = try? StudioOrigin(address) { installation = origin.url.absoluteString }
                                await model.signIn(address: address, provider: provider)
                            }
                        } label: {
                            HStack {
                                Text("Continue with \(provider.title)")
                                Spacer()
                                if loginAvailability?[provider.rawValue] == false {
                                    Text("Unavailable").font(.caption).foregroundStyle(.secondary)
                                }
                            }.frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.large)
                        .disabled(loginAvailability?[provider.rawValue] == false)
                    }
                }
                .disabled(address.isEmpty || model.signingIn || checkingLogin)
                if checkingLogin { ProgressView("Checking sign-in options").font(.caption) }
                else if !address.isEmpty && loginAvailability == nil {
                    Text("Sign-in availability not verified. The selected server will check configuration.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                if model.signingIn { ProgressView() }
                if let notice = model.notice {
                    Label(notice, systemImage: "exclamationmark.circle")
                        .foregroundStyle(.secondary).font(.callout)
                    if !installation.isEmpty {
                        Button("Try Again") { Task { await model.restore(origin: installation) } }
                            .disabled(model.signingIn)
                    }
                }
            }
            .frame(maxWidth: 360)
            .padding(32)
            .frame(maxWidth: .infinity)
            .containerRelativeFrame(.vertical, alignment: .center)
        }
        .task(id: address) { await loadLoginAvailability() }
        #if os(macOS)
        .frame(minWidth: 520, minHeight: 520)
        #else
        .scrollDismissesKeyboard(.interactively)
        #endif
    }

    @ViewBuilder private var workspace: some View {
        #if os(iOS)
        if UIDevice.current.userInterfaceIdiom == .phone { tabs } else { split }
        #else
        split
        #endif
    }

    #if os(iOS)
    private var tabs: some View {
        TabView(selection: $selection) {
            ForEach(WorkspaceSection.allCases) { section in
                NavigationStack { content(section) }
                    .tabItem { Label(section.rawValue, systemImage: section.icon) }
                    .tag(Optional(section))
            }
            NavigationStack { AccountView(model: model) }
                .tabItem { Label("Account", systemImage: "person.crop.circle") }
                .tag(nil as WorkspaceSection?)
        }
    }
    #endif

    private var split: some View {
        NavigationSplitView {
            List(selection: $selection) {
                ForEach(WorkspaceSection.allCases) { section in
                    Label(section.rawValue, systemImage: section.icon).tag(section)
                }
            }
            .navigationTitle("AgentSam")
            #if os(macOS)
            .navigationSplitViewColumnWidth(min: 190, ideal: 220)
            #endif
            .safeAreaInset(edge: .bottom) {
                #if os(macOS)
                SettingsLink {
                    Label(model.context?.account.display_name ?? "Account", systemImage: "person.crop.circle")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain).padding(12)
                #else
                NavigationLink { AccountView(model: model) } label: {
                    Label("Account", systemImage: "person.crop.circle")
                }
                .padding(12)
                #endif
            }
        } detail: {
            NavigationStack { content(selection ?? .sessions) }
                .id(selection)
        }
        .background {
            ForEach(WorkspaceSection.allCases) { section in
                Button(section.rawValue) { selection = section }
                    .keyboardShortcut(section.shortcut, modifiers: .command)
                    .hidden()
            }
        }
    }

    private func content(_ section: WorkspaceSection) -> some View {
        Group {
            switch section {
            case .sessions: SessionList(model: model)
            case .devices: DeviceList(model: model)
            case .terminals: TerminalList(model: model)
            case .native: NativeCapabilitiesView(model: model)
            case .approvals: PendingApprovalsView(model: model)
            case .connections: NativeConnectionsView(model: model)
            }
        }
        .navigationTitle(section.rawValue)
        .refreshable {
            if section == .connections { await model.loadConnections() } else { await model.refresh() }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if let notice = model.notice {
                Label(notice, systemImage: "exclamationmark.circle")
                    .font(.callout).padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.regularMaterial)
            }
        }
        #if os(macOS)
        .toolbar {
            if model.refreshing || model.loadingConnections { ProgressView().controlSize(.small) }
            Button("Refresh", systemImage: "arrow.clockwise") {
                Task { if section == .connections { await model.loadConnections() } else { await model.refresh() } }
            }.disabled(model.refreshing || model.loadingConnections)
        }
        #endif
    }
}

private struct AccountView: View {
    @ObservedObject var model: WorkspaceModel
    var body: some View {
        Form {
            if let account = model.context?.account {
                Section {
                    LabeledContent("Name", value: account.display_name ?? "Not set")
                    if let email = account.email { LabeledContent("Email", value: email) }
                    if let refresh = model.lastRefresh {
                        LabeledContent("Updated", value: refresh.formatted(date: .omitted, time: .shortened))
                    }
                }
                Section {
                    Button("Sign Out", role: .destructive) { Task { await model.signOut() } }
                }
            } else {
                Text("Sign in from the main window.").foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Account")
    }
}

private struct FeedError: View {
    let error: String
    let retry: () -> Void
    var body: some View {
        HStack {
            Label(error, systemImage: "exclamationmark.circle").font(.callout)
            Spacer()
            Button("Retry", action: retry).buttonStyle(.bordered)
        }
    }
}

private struct SessionList: View {
    @ObservedObject var model: WorkspaceModel
    @State private var search = ""

    private var groups: [(String, [StudioSession])] {
        let matches = model.sessions.filter { search.isEmpty || $0.title.localizedStandardContains(search) }
        let calendar = Calendar.current
        let today = matches.filter { calendar.isDateInToday($0.updatedDate) }
        let yesterday = matches.filter { calendar.isDateInYesterday($0.updatedDate) }
        let earlier = matches.filter { !calendar.isDateInToday($0.updatedDate) && !calendar.isDateInYesterday($0.updatedDate) }
        return [("Today", today), ("Yesterday", yesterday), ("Earlier", earlier)].filter { !$0.1.isEmpty }
    }

    var body: some View {
        List {
            if let error = model.sessionError {
                FeedError(error: error) { Task { await model.refresh() } }
            }
            ForEach(groups, id: \.0) { title, items in
                Section(title) {
                    ForEach(items) { item in
                        NavigationLink { TranscriptView(item: item, model: model) } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.title).font(.headline).lineLimit(2)
                                Text(item.updatedDate, format: .relative(presentation: .named))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            .padding(.vertical, 4)
                        }
                    }
                }
            }
            if model.hasMoreSessions {
                Button(model.loadingMore ? "Loading…" : "Load More") {
                    Task { await model.loadMoreSessions() }
                }.disabled(model.loadingMore)
            }
        }
        .searchable(text: $search, prompt: "Search chats")
        .overlay {
            if model.sessions.isEmpty && model.sessionError == nil {
                if model.refreshing { ProgressView() }
                else { ContentUnavailableView("No Chats Yet", systemImage: "bubble.left.and.bubble.right",
                                             description: Text("Your conversations appear here.")) }
            }
        }
    }
}

private struct TranscriptView: View {
    let item: StudioSession
    @ObservedObject var model: WorkspaceModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var transcript: StudioChatTranscript?
    @State private var error: String?
    @State private var loading = false

    private var current: StudioSession { model.sessions.first { $0.id == item.id } ?? item }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                if let error { FeedError(error: error) { Task { await load() } } }
                if transcript?.source == "unavailable" {
                    FeedError(error: "This conversation's messages couldn't be loaded.") { Task { await load() } }
                }
                ForEach(Array((transcript?.messages ?? []).enumerated()), id: \.offset) { _, message in
                    Bubble(message: message)
                }
            }
            .padding()
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.bottom)
        .overlay { if loading && transcript == nil { ProgressView() } }
        .navigationTitle(current.title)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        #endif
        .toolbar {
            NavigationLink { SessionDetail(item: current, model: model) } label: {
                Label("Details", systemImage: "info.circle")
            }
        }
        .task(id: scenePhase) { if scenePhase == .active { await load() } }
        .refreshable { await load() }
    }

    private func load() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        error = nil
        do {
            let result = try await model.transcript(current)
            if !Task.isCancelled { transcript = result }
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }
}

private struct Bubble: View {
    let message: StudioChatMessage
    private var mine: Bool { message.role == "user" }
    private var text: AttributedString {
        let raw = message.content ?? ""
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        return (try? AttributedString(markdown: raw, options: options)) ?? AttributedString(raw)
    }
    var body: some View {
        HStack {
            if mine { Spacer(minLength: 48) }
            VStack(alignment: .leading, spacing: 6) {
                Text(text).textSelection(.enabled)
                if let status = message.status, status != "complete" {
                    Text(readable(status)).font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(mine ? 12 : 0)
            .background(Color.accentColor.opacity(mine ? 0.14 : 0),
                        in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .contextMenu { ShareLink(item: message.content ?? "") }
            if !mine { Spacer(minLength: 0) }
        }
    }
}

private struct SessionDetail: View {
    let item: StudioSession
    @ObservedObject var model: WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var saving = false
    @State private var saved = 0
    @State private var error: String?

    var body: some View {
        Form {
            Section("Title") {
                TextField("Title", text: $title).labelsHidden()
                Button(saving ? "Saving…" : "Save") {
                    saving = true; error = nil
                    Task {
                        do { try await model.rename(item, title: title); saved += 1; dismiss() }
                        catch { self.error = error.localizedDescription }
                        saving = false
                    }
                }
                .disabled(saving || title == item.title || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || title.utf16.count > 160)
                if let error { Text(error).foregroundStyle(.secondary).font(.callout) }
            }
            Section("About") {
                LabeledContent("Updated", value: item.updatedDate.formatted())
                if let count = item.message_count { LabeledContent("Messages", value: String(count)) }
                if let used = item.last_model_key { LabeledContent("Model", value: used) }
                LabeledContent("Status", value: readable(item.state))
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Details")
        .sensoryFeedback(.success, trigger: saved)
        .task { title = item.title }
    }
}

private struct StatusRow: View {
    let icon: String
    let title: String
    let subtitle: String
    let healthy: Bool
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon).font(.title2).foregroundStyle(.tint).frame(width: 32)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.headline)
                HStack(spacing: 5) {
                    Image(systemName: healthy ? "circle.fill" : "circle").font(.system(size: 8))
                        .foregroundStyle(healthy ? Color.green : Color.secondary)
                    Text(subtitle).font(.subheadline).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

private struct DeviceList: View {
    @ObservedObject var model: WorkspaceModel
    var body: some View {
        List {
            if let error = model.machineError {
                FeedError(error: error) { Task { await model.refresh() } }
            }
            ForEach(model.machines) { machine in
                NavigationLink { DeviceDetail(machine: machine) } label: {
                    StatusRow(icon: machine.substrate == "host" ? "desktopcomputer" : "server.rack",
                              title: machine.name, subtitle: machine.observedStatus,
                              healthy: machine.deviceStatus?.verification == "verified")
                }
            }
        }
        .overlay {
            if model.machines.isEmpty && model.machineError == nil {
                if model.refreshing { ProgressView() }
                else { ContentUnavailableView("No Devices", systemImage: "desktopcomputer",
                                             description: Text("Devices you pair appear here.")) }
            }
        }
    }
}

private struct DeviceDetail: View {
    let machine: StudioMachine
    var body: some View {
        Form {
            LabeledContent("Status", value: machine.observedStatus)
            if let platform = machine.platform { LabeledContent("System", value: readable(platform)) }
            LabeledContent("Type", value: readable(machine.substrate))
            LabeledContent("Provider", value: readable(machine.provider))
            if let lane = machine.executionLane { LabeledContent("Runs", value: readable(lane)) }
        }
        .formStyle(.grouped)
        .navigationTitle(machine.name)
    }
}

private func folderName(_ terminal: StudioTerminalSession) -> String {
    guard let cwd = terminal.cwd, !cwd.isEmpty else { return "Terminal" }
    return (cwd as NSString).lastPathComponent
}

private struct TerminalList: View {
    @ObservedObject var model: WorkspaceModel
    var body: some View {
        List {
            if let error = model.terminalError {
                FeedError(error: error) { Task { await model.refresh() } }
            }
            ForEach(model.terminals) { terminal in
                let machine = model.machines.first { $0.connectionId == terminal.connection_id }
                NavigationLink { TerminalDetail(terminal: terminal, device: machine?.name) } label: {
                    StatusRow(icon: "terminal", title: folderName(terminal),
                              subtitle: [readable(terminal.status), machine?.name].compactMap { $0 }.joined(separator: " · "),
                              healthy: terminal.status == "active")
                }
            }
        }
        .overlay {
            if model.terminals.isEmpty && model.terminalError == nil {
                if model.refreshing { ProgressView() }
                else { ContentUnavailableView("No Terminals", systemImage: "terminal",
                                             description: Text("Terminals opened on your devices appear here.")) }
            }
        }
    }
}

private struct TerminalDetail: View {
    let terminal: StudioTerminalSession
    let device: String?
    var body: some View {
        Form {
            LabeledContent("Status", value: readable(terminal.status))
            if let device { LabeledContent("Device", value: device) }
            if let cwd = terminal.cwd {
                LabeledContent("Folder") { Text(cwd).textSelection(.enabled).monospaced() }
            }
        }
        .formStyle(.grouped)
        .navigationTitle(folderName(terminal))
    }
}

private struct PendingApprovalsView: View {
    @ObservedObject var model: WorkspaceModel
    var body: some View {
        List {
            Section {
                if let error = model.approvalError { Text(error).foregroundStyle(.secondary) }
                else if model.approvals.isEmpty && !model.refreshing { Text("No pending approvals.").foregroundStyle(.secondary) }
                ForEach(model.approvals) { item in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.actionSummary).font(.headline)
                        Text(item.riskLevel.capitalized + " risk").font(.caption).foregroundStyle(.secondary)
                    }.padding(.vertical, 4)
                }
                if model.approvals.count == 100 { Text("Showing the first 100 pending approvals.").font(.caption) }
            } footer: {
                Text("Read-only review. Hosted decisions must use the server-authorized approval flow.")
            }
        }
    }
}
