# Working on react-native-adto

The React Native and Expo SDK for AdTo: TypeScript in `src/`, an Expo module in `ios/` and
`android/`, a config plugin in `plugin/`, an example app in `example/`. The server and its wire
contract are in `ad-to/adto` (`docs/API_CONTRACT.md`); the roadmap there too. The Flutter SDK,
`ad-to/flutter_adto`, is the reference implementation: same behaviour, same fixtures.

## Commands

```bash
npm test && npm run typecheck && npm run format:check && npm run sync:check && npm run llms -- --check
(cd example && npx expo prebuild --no-install && cd android && ./gradlew :react-native-adto:compileDebugKotlin)
```

`npm test` fakes the native module; the example builds are what compile the Kotlin and Swift.

## Rules

- The public API follows semantic versioning: a breaking change waits for the next major version.
  Never publish without being asked.
- `ios/Shared/`, `android/src/main/java/app/adto/core/`, `ios/PrivacyInfo.xcprivacy`,
  `android/consumer-rules.pro`, `tool/check_r8_keeps.sh`, `test/fixtures/` and `test/behaviour/`'s
  `behaviour-cases.json` and `README.md` are copies
  (`tool/sync_shared.sh`); change the originals in flutter_adto or the server repo.
- A behaviour change lands in flutter_adto too, with a test in each.
- `doc/api-reference.md` is the reference; regenerate `llms.txt` after changing it.
- A defect fix starts with a failing test.
- Comments, TSDoc and test names say what and why in words: no plan item ids (`P2.12`), decision
  or review ids.
