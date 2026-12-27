import AgentSamAppleCore
import SwiftUI

/// The server is the provider registry, not the desktop binary. Account
/// inventory is independent of sign-in configuration, grant health and BYOK.
struct NativeConnectionsView: View {
    @ObservedObject var model: WorkspaceModel
    @State private var search = ""
    @State private var pending: ConnectionAction?
    @State private var confirm = false

    private enum ConnectionAction {
        case connect(StudioPlatformPlugin, StudioInstalledPlugin?)
        case account(StudioConnectionRecord.Account, Bool)
        case disconnect(StudioInstalledPlugin)
        var title: String {
            switch self {
            case .connect: return "Authorize an integration?"
            case .account(_, let revoke): return revoke ? "Disconnect Cloudflare account?" : "Use this Cloudflare account?"
            case .disconnect: return "Disconnect this integration?"
            }
        }
        var button: String {
            switch self {
            case .connect(let plugin, _): return plugin.kind == "mcp" && !plugin.installed ? "Install & Continue" : "Continue to Provider"
            case .account(_, let revoke): return revoke ? "Disconnect" : "Use Account"
            case .disconnect: return "Disconnect"
            }
        }
        var destructive: Bool {
            switch self { case .disconnect, .account(_, true): return true; default: return false }
        }
        var message: String {
            switch self {
            case .connect(let plugin, _):
                return plugin.kind == "mcp"
                    ? "Review \(plugin.name) in the provider authorization page. AgentSam requests read-only MCP consent by default."
                    : "Review \(plugin.name) and its requested permissions with the provider. The grant stays with this account on your selected server."
            case .account(let account, let revoke):
                let label = account.label ?? "Selected Cloudflare account"
                return revoke ? "Disconnect \(label) only. Other provider accounts are not selected." : "Use \(label) as the preferred Cloudflare account."
            case .disconnect(let item):
                return "Disconnect \(item.display_name) from this account. Its provider grant will no longer be available to AgentSam."
            }
        }
    }

    private var installed: [StudioInstalledPlugin] {
        (model.connectionRegistry?.plugins ?? []).filter {
            $0.plugin_kind == "oauth" || $0.auth_type == "oauth"
        }
    }
    private var discovered: [StudioPlatformPlugin] {
        model.platformPlugins.filter { plugin in
            (plugin.connectable == true || (plugin.kind == "oauth" && plugin.surface == "integration")) &&
                (search.isEmpty || plugin.name.localizedStandardContains(search) || plugin.provider.localizedStandardContains(search)) &&
                !installed.contains(where: { $0.plugin_key == plugin.pluginKey && $0.provider_key == plugin.provider })
        }
    }
    var body: some View {
        List {
            if model.loadingConnections && model.connectionRegistry == nil {
                Section { ProgressView("Loading account connections") }
            }
            if let error = model.connectionsError { Section { Label(error, systemImage: "exclamationmark.circle").foregroundStyle(.secondary) } }
            if let error = model.catalogError { Section { Label("Integration catalog: " + error, systemImage: "exclamationmark.circle").foregroundStyle(.secondary) } }
            if let message = model.connectionMessage { Section { Text(message).font(.callout).foregroundStyle(.secondary) } }
            if let registry = model.connectionRegistry {
                Section("Provider connections") {
                    ForEach(Array(registry.connections.filter { $0.kind == "oauth" }.enumerated()), id: \.offset) { _, row in
                        VStack(alignment: .leading, spacing: 5) {
                            HStack {
                                Label(row.title, systemImage: "link")
                                Spacer()
                                Text(row.status.replacingOccurrences(of: "_", with: " ").capitalized)
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            if row.account_selection_required == true {
                                Text("Provider account selection required").font(.caption).foregroundStyle(.secondary)
                            }
                            if row.provider == "cloudflare" {
                                ForEach(Array(row.accountChoices.enumerated()), id: \.offset) { _, account in
                                    HStack {
                                        Label(account.label ?? ("Cloudflare · …" + String(account.providerAccountID?.suffix(6) ?? "")), systemImage: account.preferred == true ? "checkmark.circle" : "person.crop.circle")
                                            .font(.caption)
                                        Spacer()
                                        Menu {
                                            if account.preferred != true {
                                                Button("Use this account") { review(.account(account, false)) }
                                            }
                                            Button("Disconnect this account", role: .destructive) { review(.account(account, true)) }
                                        } label: { Image(systemName: "ellipsis.circle").accessibilityLabel("Account actions") }
                                            .disabled(model.connecting || model.loadingConnections)
                                    }
                                }
                            }
                        }
                    }
                }
                Section("OAuth grants") {
                    if !registry.oauth_status.available { Text("Grant inventory unavailable").foregroundStyle(.secondary) }
                    else if registry.oauth_status.providers.isEmpty { Text("No recorded OAuth grants").foregroundStyle(.secondary) }
                    ForEach(Array(registry.oauth_status.providers.enumerated()), id: \.offset) { _, grant in
                        LabeledContent(grant.provider.replacingOccurrences(of: "_", with: " ").capitalized,
                                       value: "\(grant.activeCount) recorded")
                    }
                    Text("A recorded grant does not prove current provider API access.").font(.caption).foregroundStyle(.secondary)
                }
                Section("Installed OAuth integrations") {
                    if installed.isEmpty { Text("No OAuth installations in this registry").foregroundStyle(.secondary) }
                    ForEach(Array(installed.enumerated()), id: \.offset) { _, item in
                        HStack {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.display_name).font(.headline)
                                Text("\(human(item.setup_status)) · Health: \(human(item.health_status))")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if let plugin = model.oauthTarget(for: item) {
                                Button(item.setup_status == "connected" ? "Reconnect" : "Connect") {
                                    review(.connect(plugin, item))
                                }.disabled(model.connecting || model.loadingConnections)
                            }
                            if item.supportsTargetedDisconnect && item.setup_status == "connected" {
                                Button("Disconnect", role: .destructive) { review(.disconnect(item)) }
                                    .disabled(model.connecting || model.loadingConnections)
                            }
                        }.padding(.vertical, 3)
                    }
                }
                Section("API-key providers") {
                    ForEach(Array(registry.connections.filter { $0.kind == "byok" }.enumerated()), id: \.offset) { _, row in
                        LabeledContent(row.title, value: human(row.status))
                    }
                    Text("Credentials remain in the account Vault. These are not OAuth grants.").font(.caption).foregroundStyle(.secondary)
                }
            }
            Section("Discover integrations") {
                TextField("Find an integration", text: $search)
                if discovered.isEmpty && !model.loadingConnections && model.catalogError == nil {
                    Text("No additional matching OAuth integrations").foregroundStyle(.secondary)
                }
                ForEach(discovered) { plugin in
                    HStack {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(plugin.name).font(.headline)
                            Text(human(plugin.provider) + " · " + human(plugin.setupStatus))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if plugin.connectable == true {
                            Button("Connect") { review(.connect(plugin, nil)) }
                                .disabled(model.connecting || model.loadingConnections)
                        } else { Text("Unavailable").font(.caption).foregroundStyle(.secondary) }
                    }.padding(.vertical, 3)
                }
            }
        }
        .task { await model.loadConnections() }
        .confirmationDialog(pending?.title ?? "Review connection", isPresented: $confirm, presenting: pending) { action in
            Button(action.button, role: action.destructive ? .destructive : nil) {
                Task {
                    switch action {
                    case .connect(let plugin, let item): await model.connect(plugin, existing: item)
                    case .account(let account, let revoke): await model.changeCloudflareAccount(account, disconnect: revoke)
                    case .disconnect(let item): await model.disconnectPlugin(item)
                    }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { action in Text(action.message) }
    }
    private func review(_ action: ConnectionAction) {
        pending = action; confirm = true
    }
    private func human(_ value: String) -> String {
        value.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ").capitalized
    }
}
