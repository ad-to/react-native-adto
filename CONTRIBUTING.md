# Contributing to react-native-adto

Thanks for helping. The SDK is one of several on one contract, so a change usually touches more
than this repository; this file says where.

## Layout

| Path | What it is |
|---|---|
| `src/Adto.ts` | The SDK: initialization, links, the install registration, claims, events, consent, link management |
| `src/internal/` | The pieces the SDK is built from: request signing (`sha256.ts`, `signature.ts`), URL reading and link rules (`uri.ts`, `urlParser.ts`, `linkFilter.ts`, `linkDeduper.ts`), the install sentinel, the event queue, the store referrers, the native module wrapper |
| `src/models/` | The server's JSON as typed objects |
| `src/navigation.ts`, `src/PasteButton.tsx` | Screen tracking for React Navigation and Expo Router; the iOS paste button |
| `ios/AdtoModule.swift`, `android/src/main/java/app/adto/reactnative/` | The Expo module: maps the module's functions onto the shared native reads |
| `ios/Shared/`, `android/src/main/java/app/adto/core/`, `ios/PrivacyInfo.xcprivacy`, `android/consumer-rules.pro`, `tool/check_r8_keeps.sh` | **Copied from flutter_adto by `tool/sync_shared.sh`; do not edit here** |
| `plugin/src/` | The Expo config plugin |
| `test/` | Jest: the SDK end to end with the native module and the network faked (`harness.ts`), the shared fixtures (`fixtures/`) and behaviour cases (`behaviour/`), also copied by the sync script |
| `example/` | An Expo app with every flow |
| `doc/api-reference.md` | The API reference; `npm run llms` regenerates `llms.txt` from it |

## Commands

```sh
npm ci
npm test
npm run typecheck
npm run sync:check        # needs ../adto and ../flutter_adto checked out next to this repo; without
                          # access to the server repo: npm run sync:check -- --flutter-only
npm run llms -- --check
cd example && npx expo prebuild && npx expo run:android   # or run:ios; a device or emulator
```

## Rules

- **The wire contract lives in the server repo.** Request and response shapes follow
  `docs/API_CONTRACT.md` in ad-to/adto; a change on one side ships with the other. The golden
  fixtures under `test/fixtures/wire/` come from the server, never from here.
- **The native reads are shared as source.** Change them in flutter_adto (they are
  framework-free there too), then `npm run sync`. CI fails when the copies differ.
- **Behaviour matches the Flutter SDK.** A behaviour change lands in both SDKs, with a test in each.
- **What the SDK collects** respects `setEnabled(false)` and `AdtoConfig.collect`, and is
  declared in the privacy manifest and the disclosure table in `doc/api-reference.md`.
- A defect fix starts with a failing test.
- Comments, TSDoc and test names say what and why in words, without plan item ids (`P2.12`),
  decision or review ids: the typings and editor hovers show them to people who cannot look them up.
- The public API follows semantic versioning: a breaking change waits for the next major version.
  Never publish to npm without being asked; RELEASING.md has the steps.

Contributions are accepted under the repository's MIT license (inbound = outbound).
