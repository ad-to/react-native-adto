#!/usr/bin/env bash
# Copy what this SDK shares with the others byte for byte, or check it matches
# (shared native code stays source, never an opaque binary).
#
#   - the server's golden wire fixtures (ad-to/adto apps/worker/test/fixtures/wire)
#   - the link-URL cases every SDK runs (flutter_adto test/fixtures/url-cases.json)
#   - the behaviour cases every SDK runs, and the README that describes their
#     format (flutter_adto test/behaviour)
#   - the framework-free native reads (flutter_adto android/.../app/adto/core
#     and the four Swift files below), which the Expo module only maps, and the
#     iOS privacy manifest, which declares what they read
#   - the R8 rules that keep what those reads look up by name, and the script
#     that checks them on a release APK
#
#   tool/sync_shared.sh            copy from ../adto and ../flutter_adto
#   tool/sync_shared.sh --check    exit 1 when anything differs
#   tool/sync_shared.sh --check --flutter-only
#                                  the same without the server repo, which is
#                                  private: the wire fixtures are compared with
#                                  flutter_adto's copy of them
#   ADTO_REPO=… FLUTTER_ADTO_REPO=… tool/sync_shared.sh
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
server="${ADTO_REPO:-$here/../adto}"
flutter="${FLUTTER_ADTO_REPO:-$here/../flutter_adto}"
case "$*" in
  "" | --check) wire="$server/apps/worker/test/fixtures/wire" ;;
  "--check --flutter-only") wire="$flutter/test/fixtures/wire" ;;
  *) echo "usage: tool/sync_shared.sh [--check [--flutter-only]]" >&2; exit 2 ;;
esac
[ -d "$flutter/android/src/main/kotlin/app/adto/core" ] || { echo "flutter_adto not found at $flutter (set FLUTTER_ADTO_REPO)" >&2; exit 2; }
[ -d "$wire" ] || { echo "wire fixtures not found at $wire (set ADTO_REPO)" >&2; exit 2; }

swift_files="AdtoDevice.swift AdtoKeychain.swift AdtoInstallDates.swift AdtoPasteTargetView.swift"
pairs=(
  "$wire|test/fixtures/wire|*.json"
  "$flutter/test/fixtures|test/fixtures|url-cases.json"
  "$flutter/test/behaviour|test/behaviour|behaviour-cases.json"
  "$flutter/test/behaviour|test/behaviour|README.md"
  "$flutter/android/src/main/kotlin/app/adto/core|android/src/main/java/app/adto/core|*.kt"
)

status=0
for pair in "${pairs[@]}"; do
  IFS='|' read -r from to pattern <<<"$pair"
  mkdir -p "$here/$to"
  if [ "${1:-}" = "--check" ]; then
    for f in "$from"/$pattern; do
      cmp -s "$f" "$here/$to/$(basename "$f")" || { echo "differs: $to/$(basename "$f")"; status=1; }
    done
    for f in "$here/$to"/$pattern; do
      [ -e "$from/$(basename "$f")" ] || { echo "extra: $to/$(basename "$f")"; status=1; }
    done
  else
    rm -f "$here/$to"/$pattern
    cp "$from"/$pattern "$here/$to/"
  fi
done

for f in android/consumer-rules.pro tool/check_r8_keeps.sh; do
  if [ "${1:-}" = "--check" ]; then
    cmp -s "$flutter/$f" "$here/$f" || { echo "differs: $f"; status=1; }
  else
    cp "$flutter/$f" "$here/$f"
  fi
done

ios_from="$flutter/ios/flutter_adto/Sources/flutter_adto"
mkdir -p "$here/ios/Shared"
for f in $swift_files PrivacyInfo.xcprivacy; do
  to="ios/Shared/$f"
  [ "$f" = PrivacyInfo.xcprivacy ] && to="ios/$f"
  if [ "${1:-}" = "--check" ]; then
    cmp -s "$ios_from/$f" "$here/$to" || { echo "differs: $to"; status=1; }
  else
    cp "$ios_from/$f" "$here/$to"
  fi
done

if [ "${1:-}" = "--check" ]; then
  [ $status -eq 0 ] && echo "shared files in sync"
  exit $status
fi
echo "copied the wire fixtures, url-cases.json, the behaviour cases, the shared native files and the R8 rules"
