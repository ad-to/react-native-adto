<p align="center">
  <a href="https://adto.app"><img src=".github/adto-readme.png" alt="AdTo: React Native SDK" width="800"></a>
</p>

<div align="center">

# react-native-adto

*Deep links, deferred deep links and install attribution for React Native and Expo apps*

[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)
![Expo SDK 57](https://img.shields.io/badge/Expo-SDK%2057-000020?style=flat-square&logo=expo&logoColor=white)
![React Native 0.86](https://img.shields.io/badge/React%20Native-0.86-61DAFB?style=flat-square&logo=react&logoColor=white)
![iOS 16.4+](https://img.shields.io/badge/iOS-16.4%2B-000000?style=flat-square&logo=apple&logoColor=white)
![Android 7+](https://img.shields.io/badge/Android-7%2B%20%28API%2024%29-3DDC84?style=flat-square&logo=android&logoColor=white)
[![Documentation](https://img.shields.io/badge/Docs-docs.adto.app-141414?style=flat-square)](https://docs.adto.app/react-native/)

[Requirements](#requirements) • [Install](#install) • [Use it](#use-it) • [Events](#events) • [Consent](#consent) • [Links](#links) • [Privacy](#what-the-sdk-collects) • [Reference](#reference)

</div>

The React Native and Expo SDK for [AdTo](https://adto.app): links that open your app when it
is installed and the store when it is not, deferred deep links that survive the install, install
attribution you can audit, and post-install events.

It speaks the same contract as the Flutter SDK, [`flutter_adto`](https://github.com/ad-to/flutter_adto),
and is held to the same golden fixtures: the server's wire responses and the link-URL cases every
AdTo SDK runs. The native reads (store install referrers, the pasteboard, the paste button, the
Keychain device id) are the Flutter SDK's own Kotlin and Swift, shared as source.

> [!NOTE]
> Pre-release. Not on npm yet; the API may change until the first release.

## Requirements

- Expo SDK 57 or React Native 0.86 with [Expo modules](https://docs.expo.dev/bare/installing-expo-modules/)
  (`npx install-expo-modules` in a bare app).
- iOS 16.4+, Android 7+ (API 24).
- A development build: the SDK has native code. In Expo Go it delivers links but registers no
  install and keeps nothing between launches, and says so in debug logs.
- An AdTo account and an **SDK key** (`adto_pub_…`, dashboard Settings → SDK keys). Never ship the
  account key (`adto_…`): it can delete links.

## Install

```sh
npx expo install react-native-adto
```

### Platform setup with the config plugin (Expo)

Universal Links on iOS and App Links on Android need the link hosts in the app; the plugin writes
them when `expo prebuild` generates the native projects. In `app.json`:

```json
{
  "expo": {
    "scheme": "acme",
    "plugins": [["react-native-adto", { "username": "acme", "scheme": "acme" }]]
  }
}
```

| Option | Meaning |
|---|---|
| `username` | Your AdTo username: links are `https://<username>.<rootDomain>/<slug>`. |
| `rootDomain` | The link root, default `adto.app`. |
| `linkDomains` | Custom link domains the account serves links on, e.g. `["go.acme.com"]`. |
| `scheme` | The app's URL scheme, as on the dashboard's Apps page. |
| `testEnvironment` | Also `t-<username>.<rootDomain>`, the test environment's host. |

The plugin adds `applinks:<host>` to the Associated Domains entitlement and an
`android:autoVerify="true"` https intent filter for the hosts, plus the scheme where the app does
not declare it yet. Running it again changes nothing. The dashboard's Apps page shows this entry
filled in for your app, and its setup checklist confirms the association files are served. The
API key is not a plugin option: it goes to `initialize`, in JavaScript.

### Bare React Native

Add the same by hand: the Associated Domains capability with `applinks:<username>.adto.app`
(and each custom domain) in Xcode, and on the main activity:

```xml
<intent-filter android:autoVerify="true">
  <action android:name="android.intent.action.VIEW" />
  <category android:name="android.intent.category.DEFAULT" />
  <category android:name="android.intent.category.BROWSABLE" />
  <data android:scheme="https" />
  <data android:host="acme.adto.app" />
</intent-filter>
```

Links reach the SDK through React Native's `Linking`, so the iOS app delegate must forward
`application(_:continue:restorationHandler:)` and `application(_:open:options:)` to
`RCTLinkingManager` (the React Native template does).

## Use it

```tsx
import Adto from 'react-native-adto';

// Subscribe first: the link that opened the app arrives during initialize.
Adto.onLinkClick((click) => {
  // Route on adto_deeplink, else on the link's own deep-link path.
  const route = click.clickParams?.deepLink ?? click.linkResolution?.iosDeepLinkPath;
  if (route) router.push(`/${route}`);
});

// A new install that came from a link: route the same way.
Adto.onAppInstalled((verdict) => {
  const route = verdict.deepLink ?? verdict.routing?.deepLink;
  if (route) router.push(`/${route}`);
});

await Adto.initialize({ apiKey: 'adto_pub_…' });
```

`initialize` registers the install once per install (retried with the same idempotency key),
reads the deterministic signals first (the Play and OEM store referrers on Android, a copied link
on iOS, Meta's referrer, Apple Search Ads when enabled) and reports the link that opened the app.
`verdict.matched` says whether a link is credited, `matchSource` and `matchConfidence` say how; at
medium confidence `routing` names a link to route to without credit.

When the first launch has no connection, the registration is tried again in the same session:
after a wait (30 seconds, then longer), when the app comes back to the foreground, and as soon as
a queued event goes through. After a server error (a 5xx, 408 or 429) only the waits apply,
stretched to a longer `Retry-After`. Later launches keep trying until the install is 14 days old,
so `onAppInstalled` can also emit for the first time well after `initialize`.

### Events

```ts
// Pass name, email and phone whenever the app has them; the first identify on a new install is the signup lead
await Adto.identify({ customerId: user.id, name: user.name, email: user.email, phone: user.phone });
await Adto.trackConversion({ revenue: 9.99, currency: 'USD', transactionId: purchase.id, store: 'app_store' });
await Adto.trackEvent('level_up', { level: 3 });
await Adto.trackScreenView('product', { id: 42 });     // outside every event total
```

Pass `name`, `email` and `phone` whenever the app has them and leave out the ones it does not
(never a placeholder such as `"N/A"`; `user.phone ?? undefined` when the field can be `null`).
Call `identify` after sign-up, after every sign-in and at launch when a session is restored; an
identical call is skipped.

Events wait in a durable queue on the device and go out in batches; each carries the link that
last opened the app, so the dashboard credits re-engagement. With React Navigation or Expo Router,
report every screen instead:

```tsx
const ref = useNavigationContainerRef(); // @react-navigation/native or expo-router
useEffect(() => {
  const sub = Adto.trackNavigation(ref, { captureParams: ['id'] });
  return () => sub.remove();
}, [ref]);
```

Only the route name is sent unless `captureParams` names route params; keep personal data out of
both.

### Consent

```ts
await Adto.initialize({ apiKey, enabled: false }); // nothing is sent until the user agrees
await Adto.setEnabled(true);                        // the install, held events and the link report go out
```

While collection is off the SDK makes no request of its own and never reads the pasteboard;
events wait on the device and the link that opened the app is reported on consent. The choice is
stored and wins over `enabled` on later launches.

### The iOS paste alert

On iOS 16+ reading the pasteboard shows the system "Allow paste" alert. The SDK reads it only on
the first launch, only when a URL is there (checked silently first), and sends only an AdTo link
that names a click. `Adto.willShowPasteboardPrompt()` tells you beforehand, and
`<AdtoPasteButton />` (Apple's `UIPasteControl`) lets the user paste an invite link without the
alert. Turn the read off with `collect: ['deviceTier', 'oemReferrers']`.

### Links

`createLink`, `getLinks`, `updateLink`, `deleteLink`, `createTempLink`, `resolveLink` and
`createReferralLink` manage links from the app (creating and changing them needs an SDK key with
`links:write`). `handleUrl(url)` routes an AdTo link tapped inside the app.

### Checking the setup

```ts
const report = await Adto.diagnostics();
report.warnings; // e.g. "Android App Links: go.acme.com is none, not verified, so links open the browser."
```

It compares the build with the dashboard's record of the app: the bundle ID or package, the iOS
URL scheme, App Links verification per host, and whether the key belongs to the live account or
its test environment.

## What the SDK collects

Exactly what the Flutter SDK collects, under the same `collect` switches: the device tier (device
id, model, OS, screen, connectivity, carrier; the text size and Increase Contrast settings on iOS
only, dark mode and reduce motion on both), the store install referrers on Android, a copied
AdTo link on iOS, and what the app passes to the event calls. It never reads an advertising id;
an app that wants one on the install passes `advertisingIdProvider`. The iOS privacy manifest is
bundled; the store disclosures for each switch are in
[doc/api-reference.md](doc/api-reference.md#adtoconfig) and on
[docs.adto.app](https://docs.adto.app/sdk/device-data-and-privacy/). On Android the library
adds two normal permissions (no prompt): `ACCESS_NETWORK_STATE` and Huawei AppGallery's
`GET_COMMON_DATA`.

> [!TIP]
> The iOS text size comes from React Native's font scale, which reads as the default (17 points)
> if React Native's accessibility module is not ready yet, so an install registered at that
> moment can report 17 for another setting.

## Reference

- [doc/api-reference.md](doc/api-reference.md): every public type and member.
- `llms.txt` in the package: the same for AI coding agents.
- [docs.adto.app](https://docs.adto.app/react-native/): setup, attribution, events, privacy.
- `example/`: an Expo app with every flow (`npm run android` / `npm run ios` there, after setting
  `EXPO_PUBLIC_ADTO_API_KEY` and `ADTO_USERNAME`).
- Related: the [server](https://github.com/ad-to/adto) and the
  [Flutter SDK](https://github.com/ad-to/flutter_adto), the reference implementation.

## Development

```sh
npm install
npm test                 # Jest: the SDK end to end with the native module faked, the plugin
npm run typecheck
npm run sync:check       # the shared fixtures and native files match flutter_adto and the server
```

`tool/sync_shared.sh` copies the server's wire fixtures, the shared URL cases and the shared native
files from the sibling `adto` and `flutter_adto` checkouts; change native reads in
`flutter_adto` first, then sync. See [CONTRIBUTING.md](CONTRIBUTING.md).
