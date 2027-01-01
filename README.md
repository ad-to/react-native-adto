<p align="center">
  <a href="https://adto.app/?utm_source=react-native-adto&amp;utm_medium=readme"><img src=".github/adto-readme.png" alt="AdTo: React Native SDK" width="800"></a>
</p>

<div align="center">

# react-native-adto

*Deep links and install attribution for React Native and Expo apps, with AdTo*

[![npm](https://img.shields.io/npm/v/react-native-adto?label=react-native-adto&style=flat-square)](https://www.npmjs.com/package/react-native-adto)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)
![Expo SDK 57 and 58](https://img.shields.io/badge/Expo-SDK%2057%20%7C%2058-000020?style=flat-square&logo=expo&logoColor=white)
![React Native 0.86 to 0.88](https://img.shields.io/badge/React%20Native-0.86%20to%200.88-61DAFB?style=flat-square&logo=react&logoColor=white)
![iOS 16.4+](https://img.shields.io/badge/iOS-16.4%2B-000000?style=flat-square&logo=apple&logoColor=white)
![Android 7+](https://img.shields.io/badge/Android-7%2B%20%28API%2024%29-3DDC84?style=flat-square&logo=android&logoColor=white)
[![Documentation](https://img.shields.io/badge/Docs-docs.adto.app-141414?style=flat-square)](https://docs.adto.app/react-native/)

[Install](#install) • [Setup](#setup) • [Open links](#open-links) • [Install attribution](#install-attribution) • [Events](#events) • [Create links](#create-links) • [Privacy](#privacy) • [Testing](#testing)

</div>

With [AdTo](https://adto.app/?utm_source=react-native-adto&utm_medium=readme) you make links to your app. This package lets your React Native or
Expo app:

- **Open links.** A link opens your app when it is installed, and the store when it is not.
- **Remember the link after the install.** A new user lands on the page they tapped, even after
  going through the store.
- **Know where installs come from.** See which link brought each new user.
- **Track events.** Sign-ups, purchases and anything else, per link.

## Install

```sh
npx expo install react-native-adto
```

You need:

- Expo SDK 57 or 58, or React Native 0.86 to 0.88 with
  [Expo modules](https://docs.expo.dev/bare/installing-expo-modules/) (`npx install-expo-modules`
  in a bare app).
- iOS 16.4+ and Android 7+ (API 24).
- A development build. The SDK has native code: in Expo Go it opens links but registers no
  install and keeps nothing between launches, and its debug log says so.

## Setup

### 1. Get your SDK key

Sign up at [dashboard.adto.app](https://dashboard.adto.app/login?tab=signup&utm_source=react-native-adto&utm_medium=readme) and pick a username. Your
links will live on `<username>.adto.app`. Your **SDK key** (`adto_pub_…`) is in Dashboard →
Settings → SDK keys.

Only the SDK key goes in the app. The account key (`adto_…`) is for servers and must stay
secret: it can delete links.

### 2. Let your app open your links

**Expo:** `expo install` added the config plugin to `app.json`. Give it your username and your
app's URL scheme:

```json
{
  "expo": {
    "scheme": "acme",
    "plugins": [["react-native-adto", { "username": "acme", "scheme": "acme" }]]
  }
}
```

When `expo prebuild` generates the native projects, the plugin adds `applinks:<host>` to the
iOS Associated Domains and an `android:autoVerify="true"` intent filter on Android, plus the
scheme if the app does not declare it yet. Running it again changes nothing, and a misspelt
option fails the build.

| Option | Meaning |
|---|---|
| `username` | Your AdTo username: links are `https://<username>.<rootDomain>/<slug>`. Required. |
| `rootDomain` | The link root, default `adto.app`. |
| `linkDomains` | Your custom link domains, e.g. `["go.acme.com"]`. |
| `scheme` | The app's URL scheme, as on the dashboard's Apps page. |
| `testEnvironment` | `true` also adds `t-<username>.<rootDomain>`, the [test environment](#testing)'s host. |
| `appleAdReports` | `true` also writes the lines for [Apple's ad reports](#apples-ad-reports) into `Info.plist`. Off by default. |

**Bare React Native:** turn on the Associated Domains capability in Xcode with
`applinks:YOUR_USERNAME.adto.app` (and each custom domain), and add this to the main activity in
`android/app/src/main/AndroidManifest.xml`:

```xml
<intent-filter android:autoVerify="true">
  <action android:name="android.intent.action.VIEW" />
  <category android:name="android.intent.category.DEFAULT" />
  <category android:name="android.intent.category.BROWSABLE" />
  <data android:scheme="https" android:host="YOUR_USERNAME.adto.app" />
</intent-filter>
```

Links reach the SDK through React Native's `Linking`, so the iOS app delegate must forward
`application(_:continue:restorationHandler:)` and `application(_:open:options:)` to
`RCTLinkingManager`, as the React Native template does.

Tip: the dashboard's Apps page shows the plugin entry filled in for your app, and checks that
your link domain serves the files iOS and Android look for. Using your own domain? See
[Custom domains](https://docs.adto.app/links/custom-domains/).

### 3. Start the SDK

If your app routes incoming links, [subscribe to link clicks](#open-links) before calling
`initialize()`.

```ts
import Adto from 'react-native-adto';

await Adto.initialize({
  apiKey: 'adto_pub_your_sdk_key',
  enableDebugLogging: __DEV__,
});
```

That's it. All other options are in the [API reference](doc/api-reference.md#adtoconfig).

## Open links

Choose one way to route the launch link. Using both `onLinkClick` and `getInitialLink()` to
navigate can open the same screen twice.

**Listen for links (recommended).** Subscribe before `initialize()` to catch every open. If
nothing was listening, the link that opened the app is delivered to the first listener if it
subscribes within 60 seconds of the link arriving. Only the latest valid click is kept, so a
newer tap can replace the launch link.

```ts
import { Platform } from 'react-native';
import type { AdtoLinkClick } from 'react-native-adto';

function routeClick(click: AdtoLinkClick) {
  // Route on adto_deeplink when the URL carries one, else on the link's path for this platform.
  const link = click.linkResolution;
  const path =
    Platform.OS === 'ios'
      ? (link?.iosDeepLinkPath ?? link?.androidDeepLinkPath)
      : (link?.androidDeepLinkPath ?? link?.iosDeepLinkPath);
  const route = click.clickParams?.deepLink ?? path;
  if (route) router.push(`/${route}`);
}

Adto.onLinkClick(routeClick);
```

Links come in the order they were opened. A link waits up to about 4 seconds for its details, then comes
with `linkResolution` null: route it by `clickParams?.deepLink` or its `slug`, or open a default
screen. `initialize()` doesn't wait for the launch link's details, so its end doesn't mean that no link came.

**Or read the launch link once.** Skip the subscription above and call `getInitialLink()` after
`initialize()` for the latest click on the launch URL. A later listener won't receive that click again.

```ts
const initialLink = await Adto.getInitialLink();
if (initialLink) routeClick(initialLink);
```

The SDK skips repeats of the same URL within 10 seconds. A later tap on that URL is a new click.

For a link tapped inside the app (for example, in a chat message), `await Adto.handleUrl(url)`
returns the click. Current listeners also receive it, so route in just one place. The SDK never
replays that click to a later listener. See [React Native and Expo](https://docs.adto.app/react-native/).

## Install attribution

On the first launch, the SDK registers the install and tells you which link it came from:

```ts
Adto.onAppInstalled((install) => {
  if (install.matched) {
    console.log(`Credited to the link ${install.username}/${install.slug}`);
  } else if (install.routing) {
    console.log(`Not credited, but probably came from a link: ${install.routing.deepLink}`);
  } else {
    console.log('No link found');
  }
});

// On any later launch:
const verdict = await Adto.getAttributionData();
```

**Routing vs credit.** Use the verdict for two different things. *Routing* opens the page the
user tapped. *Credit* counts the install for a link in your reports. Being wrong about routing
costs little, so routing is given more often than credit:

- **Credit:** read `matched`. It can be `true` only at `matchConfidence` `guaranteed` or `high`,
  and the app's fraud rules can still withhold it (`fraudFlags` lists the rules the install
  tripped).
- **Routing:** read `install.routing?.deepLink ?? install.deepLink`. At `medium` confidence
  there is a route but no credit (`matched: false`).
- At `low` confidence there is neither.

```ts
Adto.onAppInstalled((install) => {
  const route = install.routing?.deepLink ?? install.deepLink;
  if (route) router.push(`/${route}`); // medium or better
  if (install.matched) creditInstall(install); // high or guaranteed only
});
```

Good to know:

- `onAppInstalled` can fire **more than once**. If better evidence arrives later, you get an
  upgraded verdict. `Adto.currentAppInstall` always holds the latest, and a listener added late
  gets it at once.
- **No internet on the first launch?** The SDK tries again: after 30 seconds (then longer), when
  the app comes back to the foreground, and on later launches until the install is 14 days old.
- Users who already had the app and just updated it are never matched to a link by a guess.

### How AdTo knows

When it can, AdTo uses exact signals instead of a guess:

- **Android:** Google Play passes the tapped link to the app (the *install referrer*). Nothing
  to set up. The SDK also reads the Huawei, vivo, Samsung and Xiaomi store referrers (Samsung
  and Xiaomi need their client library in the app), but none of those four stores is confirmed
  to pass the link through yet.
- **iOS:** the AdTo web page copies the link, and the app reads it on the first launch.
- **Apple Ads (iPhone):** Apple tells AdTo which campaign brought the install. On by default,
  see [Privacy](#privacy).
- **Optional:** Meta install referrer (`fbAppId`).

**The iOS paste alert.** On iOS 16+ reading the pasteboard shows the system "Allow Paste" alert.
The SDK reads it only on the first launch, only when a URL is there (checked silently first),
and sends only an AdTo link. `Adto.willShowPasteboardPrompt()` tells you beforehand, and
`<AdtoPasteButton />` (Apple's `UIPasteControl`) lets the user paste without the alert. To skip
the read and Apple Ads, use `collect: ['deviceTier', 'oemReferrers']`. The list is exact, so
name everything you want to keep.
Adding `'appleSearchAdsToken'` explicitly enables reads even on older installs and overrides
the dashboard switch. On iOS 16.1 through 16.5 those reads can reset SKAdNetwork conversion values.

Full details: [Deterministic attribution](https://docs.adto.app/sdk/deterministic-attribution/).

## Events

Events are saved on the phone and sent in batches. Each carries the link that last opened the
app, so the dashboard shows them per link.

```ts
// Call after sign-up, after every sign-in, and at launch when a session is restored.
// Pass name, email, phone and gender ('female' or 'male') whenever the app has them. Pass
// signInMethod only right after the user signs up or signs in, and leave it out at launch.
await Adto.identify({
  customerId: user.id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  gender: user.gender,
  signInMethod: 'google', // email, google, apple, facebook, github, phone, guest or other
});

// A purchase. The same transactionId is counted only once.
await Adto.trackConversion({
  revenue: 9.99,
  currency: 'USD',
  transactionId: purchase.transactionId,
  store: 'app_store',
});

await Adto.trackEvent('level_up', { level: 3 });
await Adto.trackScreenView('product', { id: 42 });

await Adto.flush(); // send now
await Adto.logout(); // forget the user and send what is queued
```

`flush()`, `logout()` and `dispose()` wait for a send already on its way. On a very slow network that
can take over a minute, so don't hold your sign-out screen for `logout()`.

An identical `identify` is skipped, and the first one on a new install is the user's signup lead.
Never pass a placeholder such as `"N/A"`; use `user.phone ?? undefined` when a field can be
`null`.

To track every screen with React Navigation or Expo Router:

```tsx
const ref = useNavigationContainerRef(); // @react-navigation/native or expo-router
useEffect(() => {
  const sub = Adto.trackNavigation(ref, { captureParams: ['id'] });
  return () => sub.remove();
}, [ref]);
```

Only the route name is sent, plus the params `captureParams` names. Keep personal data out of
both.

### Ask for consent first

To send nothing until the user agrees, start with `enabled: false`:

```ts
await Adto.initialize({ apiKey: 'adto_pub_your_sdk_key', enabled: false });

// Later, when the user agrees:
await Adto.setEnabled(true);
```

Until the user's first choice, the SDK sends nothing on its own and never reads the pasteboard:
events (including `identify`) wait on the phone for up to 7 days, up to 10 link reports wait in
memory, and `setEnabled(true)` sends them and registers the install. The first time, the install
waits up to 2.5 seconds for your dashboard settings, so a pasteboard or Apple Ads switch that is
off there counts. Calls your app makes itself, such as `createLink()`, still go out.

`enabled: false` only sets the starting value. The user's choice from `setEnabled` is saved on
the phone and wins over `enabled` on every later launch.

`setEnabled(false)` is an opt-out. Collection stops at once, the choice is saved, and then the SDK
discards the queued events, the held link reports, the customer, the last link open and the
previous screen. Until you call `setEnabled(true)`:

- `identify`, `logout` and the track calls do nothing;
- links still reach `onLinkClick` as parsed, but are neither reported nor resolved;
- the SDK starts and repeats no request of its own (one already sent can finish).

Turning collection on again sends nothing from before or during the opt-out. Call `identify` again
to name the customer.

Handle the error: `setEnabled(false)` rejects with an `AdtoError` of type `configuration` when the
phone's storage could not save the opt-out (tried twice) or clear the queued events. Collection
stays off while the app runs, and `setEnabled(true)` rejects too until `setEnabled(false)`
succeeds. The queued events are cleared even when the opt-out could not be saved, but an opt-out
that was never saved is lost on restart: the previous choice is still on the phone, so after a
saved yes the next launch collects again. A saved one is finished by the next `initialize`, which
rejects if the clearing fails again.

```ts
try {
  await Adto.setEnabled(false);
} catch (e) {
  // Collection is off for now. Try again.
}
```

A saved choice that cannot be read is not taken for no choice:

- After a read error (an iOS launch before the first unlock, for one), the SDK sends nothing and
  leaves what is stored as it is. It reads again when the app next comes to the foreground (unless
  you have called `setEnabled` by then), and on the next launch.
- A file that is not valid JSON (a write cut short) gives the choice it still names. One that names
  none (an empty file, the usual result of an interrupted write), or is valid JSON of the wrong
  shape, is corrupt: the SDK stays off on every launch until you call `setEnabled`.

The SDK prints a warning in both cases, even with debug logging off.

So call `setEnabled` at start-up with the answer your consent manager holds, and await it. It
replaces an unreadable choice, and once the new answer is saved, nothing stored before it is sent.
`setEnabled(true)` first clears the stored events: calls are ignored until the queue cleanup
succeeds, and if it fails `setEnabled` rejects with an `AdtoError` of type `configuration` and
collection stays off until a later call succeeds. A `logout` made while the choice cannot be read
is recorded and applied once it can.

A `setEnabled` that rejects holds for the current run of the app only. If the answer could not be
saved, or the stored events could not be cleared before a yes, the previous choice and the queued
events stay on the phone, and the next launch reads that choice again: a saved yes collects and
sends them. So call `setEnabled` again until it succeeds, and at every start-up.

More: [Events](https://docs.adto.app/sdk/events/) and
[Revenue](https://docs.adto.app/sdk/revenue/).

## Create links

Your app can make AdTo links too, for example a share button:

```ts
const link = await Adto.createLink({
  slug: 'my-link', // the only required field
  target: 'https://example.com',
  iosDeepLinkPath: 'products/42',
  androidDeepLinkPath: 'products/42',
  campaign: 'spring',
});

// A link that expires after one hour:
const temp = await Adto.createTempLink({ target: 'https://example.com', ttlSeconds: 3600 });

// One invite link per user:
const invite = await Adto.createReferralLink({ customerId: user.id });
```

`getLinks`, `updateLink`, `deleteLink` and `resolveLink` work the same way. Creating or changing
links needs an SDK key with the `links:write` permission (referral links don't). More:
[Create links from the app](https://docs.adto.app/sdk/create-links-from-the-app/).

## Privacy

The SDK sends:

- **Basic device info:** an app-specific device id (not the advertising id), the model, the OS,
  the screen, the network type and carrier, and display settings such as text size, dark mode
  and reduce motion.
- **The tapped link:** from the store on Android, or the copied link on iOS.
- **The Apple Ads token (iPhone):** AdTo asks Apple with it which of your Apple Ads campaigns
  brought the install. It is on by default and shows no prompt. To turn it off, use the
  **Apple Ads** switch in Dashboard → Integrations → Apple Ads, or pass a `collect` set
  without `appleSearchAdsToken`. To prevent the SDK from reading or sending the token even on the
  first launch, pass that `collect` set: the dashboard switch takes effect once the SDK receives
  the setting. Before then, the SDK may send a token, which the server discards when the switch is
  off. By default only new installs send it. While it is on, include **Advertising Data** in your
  App Store privacy answers.
- **What you send:** the data you pass to `identify` and the track calls.

It **never** reads the advertising id (IDFA or GAID), so you don't need the App Tracking
Transparency prompt. If you want the advertising id on the install, read it yourself and pass it
through `advertisingIdProvider`. Google Play's
[rules on using the advertising ID together with persistent identifiers](https://support.google.com/googleplay/android-developer/answer/9857753)
such as `ANDROID_ID` then apply to your app; a `collect` set without `'deviceTier'` stops the SDK
from sending `ANDROID_ID`. The list is exact: name `'adId'` and every other part you keep.

You can turn each part off with `collect`, and `setEnabled(false)` stops everything. The iOS
privacy manifest is bundled. On Android the library adds two permissions that show no prompt:
`ACCESS_NETWORK_STATE` and Huawei AppGallery's `GET_COMMON_DATA`. What to declare in the App
Store and Play Store forms:
[Device data and privacy](https://docs.adto.app/sdk/device-data-and-privacy/).

## Apple's ad reports

Apple can send you copies of the reports that ad networks get about your installs, from SKAdNetwork
and AdAttributionKit. To have them sent to AdTo, the app's `Info.plist` has to name AdTo's address.

**Expo:** turn on the plugin option and run `expo prebuild`:

```json
["react-native-adto", { "username": "acme", "scheme": "acme", "appleAdReports": true }]
```

Turning the option off again removes the lines only when `expo prebuild` makes the `ios` folder anew.
Newer Expo versions do that by default, unless you pass `--no-clean`. With an older one, run `expo prebuild --clean`.

**Bare React Native:** add these lines to your target's `Info.plist`, at the top level:

```xml
<key>NSAdvertisingAttributionReportEndpoint</key>
<string>https://adto.app</string>
<key>AttributionCopyEndpoint</key>
<string>https://adto.app</string>
```

- **You need both lines.** Each one is for another of Apple's two frameworks, so with one of them AdTo
  gets only a part of the reports.
- **Each key takes one address.** When another tool's address is there, the plugin leaves it and
  prints a warning. To replace it, set the key to `https://adto.app` under `ios.infoPlist` in your
  app config. If a plugin of that tool writes the address, remove that setting too: it would write it
  again. Replacing the address stops the reports to that tool.
- **Apple sends nothing until the app has set its conversion value once.** This SDK does not do that
  yet, so for now another SDK or your own code has to.
- **The SDK can tell you when the lines are missing.** When you have begun the setup in the
  dashboard, it prints what is missing once in each launch with `enableDebugLogging: true`, and
  `diagnostics()` lists it.

## Testing

Keep test installs out of your real numbers. In Dashboard → Settings → Test environment, create a
test account (`t-<username>`). Use its key in debug builds:

```ts
await Adto.initialize({
  apiKey: __DEV__ ? testSdkKey : liveSdkKey,
});
```

In debug builds, also set `testEnvironment: true` in the config plugin (bare React Native: add
`t-<username>.adto.app` to the associated domains and intent filter).

To test a fresh install:

1. Delete the app from the phone. On Android, `adb shell pm clear <package>` is not enough:
   Google Play keeps the original install's referrer until the app is installed again.
2. Tap one of your AdTo links.
3. Install the app again and open it (a development build, not Expo Go). `onAppInstalled` fires.

On a phone that had the app before, AdTo normally counts this as a reinstall (`isReinstall`),
which can still match the link. For an Android phone to count as new,
[erase it in the dashboard](https://docs.adto.app/dashboard/installs/) before you install again.
An iPhone remembers the app in its Keychain, so use one that never had it.

You get `matched: true` only when an exact signal reaches the app. On Android, that is the app
installed from Google Play through the link (an app that was not installed through the link has
no matching store referrer). On iOS, it is the link copied by the AdTo page, with "Allow Paste"
tapped. Without one, you may get a route at `medium` confidence with `matched: false`.

Something not working? `Adto.diagnostics()` checks your build against the dashboard and lists
what is wrong:

```ts
const report = await Adto.diagnostics();
report.warnings; // e.g. "Android App Links: go.acme.com is not verified, so its links open the browser."
```

It compares the bundle ID or package, the iOS URL scheme, App Links verification per host, and
whether the key belongs to the live account or its test environment. More:
[Testing](https://docs.adto.app/sdk/testing/).

## More

- [Documentation](https://docs.adto.app/react-native/): setup, attribution, events, privacy and
  troubleshooting.
- [`doc/api-reference.md`](doc/api-reference.md): every type and method.
- [`llms.txt`](llms.txt): the same reference in one file, for AI coding tools.
- [`example/`](example): an Expo app with every flow. Set `EXPO_PUBLIC_ADTO_API_KEY` and
  `ADTO_USERNAME`, then `npm run android` or `npm run ios` there.
- [Flutter SDK](https://github.com/ad-to/flutter_adto), which this SDK matches: the same wire
  contract and test fixtures, and the same Kotlin and Swift for the native reads.

## Development

```sh
npm install
npm test # Jest: the SDK end to end with the native module faked, and the plugin
npm run typecheck
npm run sync:check # the shared fixtures and native files match flutter_adto and the server
```

`tool/sync_shared.sh` copies the server's wire fixtures, the shared URL cases and the shared
native files from the sibling `adto` and `flutter_adto` checkouts; change native reads in
`flutter_adto` first, then sync. See [CONTRIBUTING.md](CONTRIBUTING.md).
