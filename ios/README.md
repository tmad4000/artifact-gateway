# Artifact Gateway — iOS app

A native SwiftUI shell around the Artifact Gateway web UI. It opens a
user-configured gateway URL in a `WKWebView` with back/forward/home/reload,
loading and error states, and hands off any link that leaves the gateway host
to Safari.

- **App name:** Artifact Gateway
- **Bundle id:** `com.ideaflow.artifactgateway`
- **Min iOS:** 16.0

## First launch

Onboarding asks for a gateway URL (plus an optional display label) and offers
two presets:

- `https://artifact-gateway.jacobcole.net/` — public/setup/share routes only
- `https://m3-laptop-server.tailb2a35c.ts.net:9476/` — full private browsing;
  requires Tailscale on the device. Note: this URL does NOT respond from the
  M3 itself (tailscale serve doesn't loop back), so test it from a phone/iPad
  on the tailnet, not the iOS simulator running on the M3.

Settings (gear icon) can change the URL later. Only the URL and label are
stored (UserDefaults) — no credentials in this slice.

## Build

The Xcode project is generated — don't edit `ArtifactGateway.xcodeproj`, it's
gitignored.

```bash
brew install xcodegen   # if needed
cd ios
xcodegen generate
xcodebuild -project ArtifactGateway.xcodeproj -scheme ArtifactGateway \
  -destination 'generic/platform=iOS Simulator' build CODE_SIGNING_ALLOWED=NO
```

Simulator smoke:

```bash
xcrun simctl install booted \
  ~/Library/Developer/Xcode/DerivedData/ArtifactGateway-*/Build/Products/Debug-iphonesimulator/ArtifactGateway.app
xcrun simctl launch booted com.ideaflow.artifactgateway
```

## TestFlight

Headless pipeline (same pattern as NoteStream): dedicated `fastlane_signing`
keychain, match repo `tmad4000/ios-certificates`, creds under
`~/.config/fastlane/`.

```bash
cd ios
fastlane beta          # ensure app record -> match -> gym -> pilot
fastlane build_status  # check processing state
```

`CFBundleVersion` is the epoch at build time, so every upload is unique.
ATS: no exceptions — the app expects https gateways (http URLs are accepted
in settings but will be blocked by ATS in release builds; use https or a
tailnet HTTPS serve URL).
