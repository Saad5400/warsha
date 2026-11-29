#!/bin/bash
# Run on a macOS host after installing the locked pods and copying the native web build.
set -euo pipefail
umask 077
: "${RUNNER_TEMP:?}" "${IOS_DISTRIBUTION_P12_BASE64:?}" "${IOS_DISTRIBUTION_P12_PASSWORD:?}" "${IOS_APP_STORE_PROFILE_BASE64:?}"
work="$RUNNER_TEMP/warsha-signing"
mkdir -p "$work" "$RUNNER_TEMP/warsha-delivery"
chain="$work/signing.keychain-db"
trap 'security delete-keychain "$chain" 2>/dev/null || true' EXIT
echo "Importing the distribution identity"
pw=$(openssl rand -hex 24)
security create-keychain -p "$pw" "$chain"
security set-keychain-settings -lut 1800 "$chain"
security unlock-keychain -p "$pw" "$chain"
printf %s "$IOS_DISTRIBUTION_P12_BASE64" | base64 -D > "$work/dist.p12"
printf %s "$IOS_APP_STORE_PROFILE_BASE64" | base64 -D > "$work/profile.mobileprovision"
security import "$work/dist.p12" -k "$chain" -P "$IOS_DISTRIBUTION_P12_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security
security list-keychains -d user -s "$chain" "$HOME/Library/Keychains/login.keychain-db"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pw" "$chain" >/dev/null
echo "Checking the provisioning profile"
security cms -D -i "$work/profile.mobileprovision" > "$work/profile.plist"
uuid=$(plutil -extract UUID raw -o - "$work/profile.plist")
test "$(plutil -extract Entitlements.application-identifier raw -o - "$work/profile.plist")" = '629434R6B3.sa.sb.warsha'
for folder in "$HOME/Library/MobileDevice/Provisioning Profiles" "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"; do
  mkdir -p "$folder"
  cp "$work/profile.mobileprovision" "$folder/$uuid.mobileprovision"
done
# Project-level signing options would leak into pod targets. Configure only the app
# in this disposable runner checkout. The device archive pins the distribution profile.
python3 - <<'PY'
from pathlib import Path
p=Path('app/ios/App/App.xcodeproj/project.pbxproj')
s=p.read_text()
assert s.count('CODE_SIGN_STYLE = Automatic;') == 2
p.write_text(s.replace('CODE_SIGN_STYLE = Automatic;', '''CODE_SIGN_STYLE = Manual;
                "CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "Apple Distribution";
                "PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]" = "Warsha App Store";'''))
PY
echo "Archiving the device build"
xcodebuild -workspace app/ios/App/App.xcworkspace -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$work/Warsha.xcarchive" \
  -derivedDataPath "$RUNNER_TEMP/warsha-device-dd" COMPILER_INDEX_STORE_ENABLE=NO archive
cat >"$work/export.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>teamID</key><string>629434R6B3</string>
<key>signingStyle</key><string>manual</string>
<key>manageAppVersionAndBuildNumber</key><false/>
<key>provisioningProfiles</key><dict><key>sa.sb.warsha</key><string>Warsha App Store</string></dict>
</dict></plist>
PLIST
echo "Exporting the signed archive"
xcodebuild -exportArchive -archivePath "$work/Warsha.xcarchive" \
  -exportOptionsPlist "$work/export.plist" -exportPath "$work/export"
cp "$work"/export/*.ipa "$RUNNER_TEMP/warsha-delivery/Warsha-1.0-1.ipa"
unzip -q "$RUNNER_TEMP/warsha-delivery/Warsha-1.0-1.ipa" -d "$work/check"
app="$work/check/Payload/App.app"
codesign --verify --deep --strict "$app"
codesign -d --entitlements :- "$app" > "$work/entitlements.plist" 2>/dev/null
python3 - "$app" "$work/entitlements.plist" <<'PY'
import plistlib,sys
from pathlib import Path
app=Path(sys.argv[1]); info=plistlib.loads((app/'Info.plist').read_bytes())
ent=plistlib.loads(Path(sys.argv[2]).read_bytes())
assert (info['CFBundleIdentifier'],info['CFBundleShortVersionString'],info['CFBundleVersion'])==('sa.sb.warsha','1.0','1')
assert ent['application-identifier']=='629434R6B3.sa.sb.warsha'
assert 'applinks:warsha.sb.sa' in ent['com.apple.developer.associated-domains']
assert not ent.get('get-task-allow',False)
for f in ['public/index.html','public/pyodide/pyodide.asm.wasm','PrivacyInfo.xcprivacy','embedded.mobileprovision']:
    assert (app/f).is_file(),f
print('Verified signed distribution IPA, bundle resources and entitlements.')
PY
