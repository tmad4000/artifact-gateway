import SwiftUI

struct ContentView: View {
    @ObservedObject var settings: GatewaySettings
    @StateObject private var web: WebViewModel
    @State private var showSettings = false

    init(settings: GatewaySettings) {
        self.settings = settings
        _web = StateObject(wrappedValue: WebViewModel(settings: settings))
    }

    var body: some View {
        NavigationStack {
            ZStack {
                GatewayWebView(model: web)
                    .ignoresSafeArea(edges: .bottom)

                if let error = web.loadError {
                    errorView(error)
                }

                if web.isLoading {
                    VStack {
                        ProgressView(value: web.progress)
                            .progressViewStyle(.linear)
                            .tint(.accentColor)
                        Spacer()
                    }
                }
            }
            .navigationTitle(settings.effectiveLabel)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarLeading) {
                    Button { web.webView.goBack() } label: {
                        Image(systemName: "chevron.left")
                    }
                    .disabled(!web.canGoBack)
                    Button { web.webView.goForward() } label: {
                        Image(systemName: "chevron.right")
                    }
                    .disabled(!web.canGoForward)
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button { web.loadGatewayHome() } label: {
                        Image(systemName: "house")
                    }
                    Button { web.reload() } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    Button { showSettings = true } label: {
                        Image(systemName: "gearshape")
                    }
                }
            }
            .sheet(isPresented: $showSettings) {
                SettingsSheet(settings: settings) {
                    web.loadGatewayHome()
                }
            }
            .onAppear {
                if web.currentURL == nil { web.loadGatewayHome() }
            }
        }
    }

    private func errorView(_ message: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: "wifi.exclamationmark")
                .font(.system(size: 40))
                .foregroundStyle(.secondary)
            Text("Can’t reach the gateway")
                .font(.headline)
            Text(message)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            if settings.gatewayHost?.hasSuffix(".ts.net") == true {
                Text("This looks like a tailnet URL — make sure Tailscale is connected on this device.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            HStack {
                Button("Retry") { web.reload() }
                    .buttonStyle(.borderedProminent)
                Button("Settings") { showSettings = true }
                    .buttonStyle(.bordered)
            }
            Text(GatewaySettings.versionString)
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.systemBackground))
    }
}
