import SwiftUI

@main
struct ArtifactGatewayApp: App {
    @StateObject private var settings = GatewaySettings.shared
    @State private var onboardingDone = false

    var body: some Scene {
        WindowGroup {
            if settings.hasOnboarded || onboardingDone {
                ContentView(settings: settings)
            } else {
                OnboardingView(settings: settings) {
                    onboardingDone = true
                }
            }
        }
    }
}
