# Working on react-native-dectog

The React Native and Expo SDK for DecTog: TypeScript in `src/`, an Expo module in `ios/` and
`android/`, a config plugin in `plugin/`, an example app in `example/`. The server and its wire
contract are in `DecTog/dectog` (`docs/API_CONTRACT.md`); the roadmap there too. The Flutter SDK,
`DecTog/flutter_dectog`, is the reference implementation: same behaviour, same fixtures.

## Commands

```bash
npm test && npm run typecheck && npm run format:check && npm run sync:check && npm run llms -- --check
(cd example && npx expo prebuild --no-install && cd android && ./gradlew :react-native-dectog:compileDebugKotlin)
```

`npm test` fakes the native module; the example builds are what compile the Kotlin and Swift.

## Rules

- Pre-release: the API may change until the first npm release. Never publish without being asked.
- `ios/Shared/`, `android/src/main/java/app/dectog/core/`, `ios/PrivacyInfo.xcprivacy` and
  `test/fixtures/` are copies (`tool/sync_shared.sh`); change the originals in flutter_dectog or the
  server repo.
- A behaviour change lands in flutter_dectog too, with a test in each.
- `doc/api-reference.md` is the reference; regenerate `llms.txt` after changing it.
- A defect fix starts with a failing test.
- Comments, TSDoc and test names say what and why in words: no plan item ids (`P2.12`), decision
  or review ids.
