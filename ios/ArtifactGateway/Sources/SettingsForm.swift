import SwiftUI

/// Shared form used by both first-launch onboarding and in-app settings.
struct GatewayURLForm: View {
    @Binding var urlText: String
    @Binding var labelText: String

    var body: some View {
        Section {
            TextField("https://your-gateway.example.com/", text: $urlText)
                .keyboardType(.URL)
                .textContentType(.URL)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            TextField("Display label (optional)", text: $labelText)
        } header: {
            Text("Gateway URL")
        } footer: {
            if !urlText.isEmpty && !GatewaySettings.isValidGatewayURL(urlText) {
                Text("Enter a valid http(s) URL.").foregroundStyle(.red)
            } else {
                Text("The public URL serves setup and share routes. For private browsing, use your own tailnet or LAN gateway URL.")
            }
        }

        Section("Presets") {
            ForEach(GatewaySettings.presets) { preset in
                Button {
                    urlText = preset.url
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack {
                            Text(preset.label).fontWeight(.medium)
                            Spacer()
                            if urlText == preset.url {
                                Image(systemName: "checkmark").foregroundStyle(.tint)
                            }
                        }
                        Text(preset.url)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        Text(preset.note)
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                    }
                }
                .buttonStyle(.plain)
                .contentShape(Rectangle())
            }
        }
    }
}

/// First-launch onboarding.
struct OnboardingView: View {
    @ObservedObject var settings: GatewaySettings
    var onDone: () -> Void

    @State private var urlText: String = GatewaySettings.presets[0].url
    @State private var labelText: String = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Image(systemName: "shippingbox.and.arrow.backward.fill")
                            .font(.system(size: 40))
                            .foregroundStyle(.tint)
                        Text("Artifact Gateway")
                            .font(.title2.bold())
                        Text("Browse and share your personal artifact library — reports, pages, folders, and unlisted shares — from your own gateway server.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                }
                GatewayURLForm(urlText: $urlText, labelText: $labelText)
                Section {
                    Button {
                        settings.gatewayURLString = settings.normalized(urlText)
                        settings.displayLabel = labelText
                        settings.hasOnboarded = true
                        onDone()
                    } label: {
                        Text("Open Gateway").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(!GatewaySettings.isValidGatewayURL(urlText))
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
                Section {
                    Text(GatewaySettings.versionString)
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .listRowBackground(Color.clear)
                }
            }
            .navigationTitle("Welcome")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

/// In-app settings sheet for switching the gateway later.
struct SettingsSheet: View {
    @ObservedObject var settings: GatewaySettings
    var onApply: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var urlText: String = ""
    @State private var labelText: String = ""

    var body: some View {
        NavigationStack {
            Form {
                GatewayURLForm(urlText: $urlText, labelText: $labelText)
                Section {
                    LabeledContent("Version", value: GatewaySettings.versionString)
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        settings.gatewayURLString = settings.normalized(urlText)
                        settings.displayLabel = labelText
                        dismiss()
                        onApply()
                    }
                    .disabled(!GatewaySettings.isValidGatewayURL(urlText))
                }
            }
            .onAppear {
                urlText = settings.gatewayURLString
                labelText = settings.displayLabel
            }
        }
    }
}
