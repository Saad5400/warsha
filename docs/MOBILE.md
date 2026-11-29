# Warsha on Android and iOS

The app ID on both platforms is `sa.sb.warsha`. The native projects in `app/android` and `app/ios` package the editor, fonts, tutorials, Python standard library, .NET engine and web tooling from `app/dist-native`. Java loads CheerpJ from its licensed CDN. Clang and optional Python packages need a network connection on first use.

## Build and run

Use Node 22.12+ or 24, JDK 21, and the .NET 9 SDK with the `wasm-tools` workload. Android uses SDK 36. iOS uses macOS, Xcode and CocoaPods. The minimum OS versions are Android 10 and iOS 16.4. Install the current Android System WebView to enable shared memory for Python, C, C# and debugging.

```sh
cd app
npm ci
npm run mobile:sync
npx cap open android
npx cap open ios
```

Use `npm run mobile:android` or `npm run mobile:ios` to rebuild the editor, sync and run on a selected device. Android Studio can build a signed bundle using **Generate Signed App Bundle**. The command-line equivalents for local testing and an unsigned release bundle are `./gradlew assembleDebug bundleRelease` in `app/android`. Open `App.xcworkspace` on the Mac, select your signing team and use **Product → Archive** for TestFlight.

For a signed command-line Play bundle, set `WARSHA_UPLOAD_STORE` to the absolute upload-keystore path and provide `WARSHA_UPLOAD_STORE_PASSWORD`, `WARSHA_UPLOAD_KEY_ALIAS` and `WARSHA_UPLOAD_KEY_PASSWORD` through your local environment or CI secret store.

## App integration

- The OS document picker saves ZIP projects, individual files and figures. PDF, image and link sharing use the system share sheet. Opening a ZIP from Files launches the import preview for a new project. Source files remain in the app’s private workspace.
- Native credentials use the iOS Keychain or Android Keystore-backed storage. The app opens the editor without signing in and can reopen local projects offline.
- Android serves bundled assets at `https://warsha.localhost`. Its isolation allowlist covers that origin. On iOS a loopback-only HTTP server at `http://localhost:18473` supplies worker isolation headers, byte ranges and a stable storage origin. Treat changes to either origin as a project-data migration.
- The API defaults to `https://warsha-api.sb.sa`. To use a staging endpoint set `WARSHA_MOBILE_API=https://…` when building the native bundle. Web development's `.env.local` and its static bearer token do not configure a mobile build.
- Every store build includes a working offline editor. The app checks the existing Warsha website for a signed web maintenance update on launch and resume, with a 30-minute interval within a session. The native updater verifies the downloaded archive and queues it for the next cold start. Startup failures fall back to the working bundle. Updates never interrupt an active editor to install. The Capgo plugin runs in manual mode with its hosted updater, telemetry and channel endpoints disabled.
- Backend changes take effect with an API deploy. Lesson content, UI styling and compatible maintenance fixes to already reviewed web features can use the signed channel. New or materially changed iOS functionality goes through App Review. Native plugins, permissions, entitlements and bundled language-engine changes require a new store binary on the affected platform.

## Publish a web maintenance update

Keep a copy of the exact `dist-native` submitted with each store version/build. Develop and test the patch using the normal native build. The packer checks the native contract against that baseline, retains its runtime binaries, and overlays the web entry, frontend assets, tutorial resources and privacy page. Only publish eligible changes on each platform. Describe the channel in review notes.

From `app/`, set `WARSHA_UPDATE_PRIVATE_KEY` to the Warsha update signing key outside the repository. Run `npm run mobile:update -- BASELINE_DIR NEW_OUTPUT_DIR both 1.0 1 1` for the first eligible patch to store version 1.0 build 1. Select `android` or `ios` for a platform-specific patch. Increase the last number for every promotion on that channel. Keep the update key and Android upload key backed up separately.

Publish the generated `warsha-web.zip` as a release asset on the public Saad5400/warsha repository under the exact tag printed by the tool. Download and verify that asset before copying the generated `mobile-updates/` manifests into `app/public/` and deploying the website. The archive URL is immutable. Each manifest is signed for the app, platform, native version, build and release sequence. An empty channel serves HTTP 204. To roll back a healthy but unwanted patch, publish the known-good web assets with a higher sequence. This process uses local signing, ordinary GitHub Releases and the existing website. It consumes zero GitHub Actions minutes and requires no OTA subscription.

## Device verification

With the debug APK installed on an English-language QA emulator and `adb` available, run `npm ci` in `tools/qa`, then `ANDROID_SERIAL=emulator-5554 node mobile-android.mjs` from that directory. The test opens project links through Android, verifies exact compiler JAR ranges and runs interactive Python, C# and TypeScript, opens an HTML preview and reopens the app to check project persistence.

## Release configuration

Deploy the API and database migration with the web frontend before submitting the native clients. Check sign-in, live rooms, account deletion and both public URLs on that deployment. The site build generates OS association files from the production signing identities supplied as Docker build arguments.

| Website build argument | Value |
| --- | --- |
| `WARSHA_ANDROID_CERT_SHA256` | Colon-delimited SHA-256 fingerprint of the **Play app signing certificate**. Production defaults to the certificate from Warsha’s Play Console Digital Asset Links snippet. Comma-separate fingerprints during a signing-key rotation. |
| `WARSHA_APPLE_TEAM_ID` | Apple Developer team ID for `sa.sb.warsha`. The production site defaults to the registered team `629434R6B3`. Enable Associated Domains for that App ID and provisioning profile. |

After deployment, request `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association` on `warsha.sb.sa` and open a real project and room link on a signed device. An unsigned simulator build or debug APK cannot establish production domain ownership.

Keep development builds and tests local. Use a local Mac for iOS verification when available. Reserve GitHub Actions for a final iOS release-candidate check immediately before TestFlight, only if that check still needs a hosted Mac. The total allowance for this task is 10 Actions minutes across all runs and retries. Check the remaining allowance and how the runner is billed before starting a hosted run.

## Store submission and review

Use the deployed **/privacy.html** and **/delete-account/** URLs for the privacy and account-deletion fields. Declare the optional account email, account identifier, anonymous collaboration device identifier, cloud project content and collaboration data in App Privacy and Play Data safety. The native build omits website analytics and session replay. Complete the age and target audience declarations for the audience actually offered the app. Use the project's support contact from the privacy page.

Reviewers can start without an account. Create a Python project, edit the starter, run it, type into the console, close and reopen the app, then export the ZIP to Files. Open it again to see the import preview. Signing up enables cloud projects. The Account panel offers password-confirmed deletion. Provide a working review account privately through the review console when submitting account features. Describe Java and C runtime downloads and editable student programs in the review notes. Check real-device keyboard, VoiceOver/TalkBack, RTL, file pickers, safe areas and a release-signed build before submission.

Apple documents its educational-code provision in section 2.5.2 and its account requirement in section 5.1.1(v). Google Play requires both an in-app deletion path and an externally accessible web resource. [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) · [Google Play account deletion](https://support.google.com/googleplay/android-developer/answer/13327111)
