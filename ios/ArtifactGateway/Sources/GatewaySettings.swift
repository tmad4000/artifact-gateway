import Foundation
import Combine

/// A quick-start preset for the gateway URL field.
struct GatewayPreset: Identifiable {
    let id = UUID()
    let label: String
    let url: String
    let note: String
}

/// User-configurable gateway settings, persisted in UserDefaults.
/// URLs only — no credentials are stored in this slice.
final class GatewaySettings: ObservableObject {
    static let shared = GatewaySettings()

    static let presets: [GatewayPreset] = [
        GatewayPreset(
            label: "Public gateway",
            url: "https://artifact-gateway.jacobcole.net/",
            note: "Public/setup/share routes only"
        ),
        GatewayPreset(
            label: "Tailnet gateway (M3)",
            url: "https://m3-laptop-server.tailb2a35c.ts.net:9476/",
            note: "Full private browsing — requires Tailscale VPN on this device"
        ),
    ]

    @Published var gatewayURLString: String {
        didSet { defaults.set(gatewayURLString, forKey: Keys.gatewayURL) }
    }
    @Published var displayLabel: String {
        didSet { defaults.set(displayLabel, forKey: Keys.displayLabel) }
    }
    @Published var hasOnboarded: Bool {
        didSet { defaults.set(hasOnboarded, forKey: Keys.hasOnboarded) }
    }

    private let defaults: UserDefaults

    private enum Keys {
        static let gatewayURL = "gatewayURL"
        static let displayLabel = "gatewayDisplayLabel"
        static let hasOnboarded = "hasOnboarded"
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.gatewayURLString = defaults.string(forKey: Keys.gatewayURL)
            ?? GatewaySettings.presets[0].url
        self.displayLabel = defaults.string(forKey: Keys.displayLabel) ?? ""
        self.hasOnboarded = defaults.bool(forKey: Keys.hasOnboarded)
    }

    var gatewayURL: URL? {
        URL(string: normalized(gatewayURLString))
    }

    /// The host the in-app web view treats as "inside the gateway".
    var gatewayHost: String? {
        gatewayURL?.host?.lowercased()
    }

    var effectiveLabel: String {
        if !displayLabel.trimmingCharacters(in: .whitespaces).isEmpty {
            return displayLabel
        }
        return gatewayHost ?? "Gateway"
    }

    /// Adds https:// when the user types a bare host.
    func normalized(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return trimmed }
        if trimmed.contains("://") { return trimmed }
        return "https://" + trimmed
    }

    static func isValidGatewayURL(_ raw: String) -> Bool {
        let candidate = shared.normalized(raw)
        guard let url = URL(string: candidate),
              let scheme = url.scheme?.lowercased(),
              ["http", "https"].contains(scheme),
              let host = url.host, !host.isEmpty
        else { return false }
        return true
    }

    static var versionString: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "v\(version) (\(build))"
    }
}
