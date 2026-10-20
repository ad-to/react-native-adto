#!/usr/bin/env bash
# Copy what this SDK shares with the others byte for byte, or check it matches
# (shared native code stays source, never an opaque binary).
#
#   - the server's golden wire fixtures (DecTog/dectog apps/worker/test/fixtures/wire)
#   - the link-URL cases every SDK runs (flutter_dectog test/fixtures/url-cases.json)
#   - the framework-free native reads (flutter_dectog android/.../app/dectog/core
#     and the four Swift files below), which the Expo module only maps, and the
#     iOS privacy manifest, which declares what they read
#
#   tool/sync_shared.sh            copy from ../dectog and ../flutter_dectog
#   tool/sync_shared.sh --check    exit 1 when anything differs
#   DECTOG_REPO=… FLUTTER_DECTOG_REPO=… tool/sync_shared.sh
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
server="${DECTOG_REPO:-$here/../dectog}"
flutter="${FLUTTER_DECTOG_REPO:-$here/../flutter_dectog}"
[ -d "$server/apps/worker/test/fixtures/wire" ] || { echo "server repo not found at $server (set DECTOG_REPO)" >&2; exit 2; }
[ -d "$flutter/android/src/main/kotlin/app/dectog/core" ] || { echo "flutter_dectog not found at $flutter (set FLUTTER_DECTOG_REPO)" >&2; exit 2; }

swift_files="DectogDevice.swift DectogKeychain.swift DectogInstallDates.swift DectogPasteTargetView.swift"
pairs=(
  "$server/apps/worker/test/fixtures/wire|test/fixtures/wire|*.json"
  "$flutter/test/fixtures|test/fixtures|url-cases.json"
  "$flutter/android/src/main/kotlin/app/dectog/core|android/src/main/java/app/dectog/core|*.kt"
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

ios_from="$flutter/ios/flutter_dectog/Sources/flutter_dectog"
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
echo "copied the wire fixtures, url-cases.json and the shared native files"
