# Releasing react-native-adto

Not published yet. The Flutter SDK went out on its own (flutter_dectog 1.0.0 on pub.dev,
2026-11-04, renamed flutter_adto); this SDK's first npm release is still to come, and nobody
publishes it without being asked.

When it comes:

1. Version in `package.json`, `src/version.ts` and `CHANGELOG.md`, together (`test/publicApi.test.ts`
   checks the first two agree).
2. `npm run sync:check`, `npm test`, `npm run typecheck`, `npm run llms -- --check`, and the native
   builds of `example/` on both platforms.
3. `npm pack --dry-run`: the tarball holds `build/`, `plugin/build/`, `app.plugin.js`, the native
   sources, `llms.txt`, `doc/` and the license, and no tests.
4. Tag `v<version>`; `.github/workflows/publish.yml` checks that the tag, `package.json`,
   `src/version.ts` and `CHANGELOG.md` agree, tests, builds and publishes with npm's trusted
   publishing (OIDC, with provenance), never with a long-lived token.
5. The first version only: npm trusts a workflow only for a package that already exists, so
   1.0.0 is published by hand, from a clean checkout of the tag
   (`npm ci && npm run build && npm publish --access public`, with 2FA); that tag's workflow run
   then stops at its publish step, as 1.0.0 is already on npm. Add the trusted publisher on
   npmjs.com (the package's settings: GitHub Actions, `ad-to/react-native-adto`,
   `publish.yml`, environment `npm`) and the `npm` environment in the repository; every later
   version goes through the workflow.
