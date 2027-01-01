# Changelog

All notable changes to react-native-adto are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **`appleAdReports: true` in the Expo config plugin (iOS).** Apple can send AdTo copies of the reports
  that ad networks get about your installs, when the app's `Info.plist` names AdTo's address.
  `expo prebuild` now writes the two lines for you. The option is off by default. A key that has
  another address stays as it is, and the build prints a warning. The README has
  [the option and the lines](README.md#apples-ad-reports).
- **A hint when these lines are missing (iOS).** For an account that has begun this setup, the SDK
  prints once in each launch what to add, or that another tool gets the reports. It does so with
  `enableDebugLogging` only. `diagnostics()` has the same text in its warnings.
- The registration of an install says whether the lines are there, in the new field
  `apple_ad_reports_endpoint` (iOS): `adto` (both lines), `partial` (one of the two), `other` or
  `none`. Another address is never sent.
- `appleAdReports` and `appleAdReportsEndpoint` in `AdtoSdkConfig`, which `diagnostics()` returns.

All of this takes a new native build. A JavaScript-only (OTA) update says nothing about the lines.

## [1.3.0] - 2026-12-31

**Read this before you update an iPhone app: the Apple Ads token is now on by default.** While it
is on, your App Store privacy answers need **Advertising Data**. To keep it off, use the Apple Ads
switch in the dashboard (Integrations → Apple Ads) or pass a `collect` set without
`appleSearchAdsToken`. An app that already passes a `collect` set sees no change.

**Ship a new native build with this update.** The privacy manifest and part of the fixes are in
native files. A JavaScript-only (OTA) update on an older binary does not include them. A
JavaScript-only update already turns the token on.

**`initialize()` no longer waits for the launch link's details.** If your app looked right after it
for the link that `onLinkClick` had delivered, act in `onLinkClick` itself or await
`getInitialLink()`.

### Changed

- **The Apple Ads token is now on by default on iPhone**, so the dashboard shows which Apple Ads
  campaign brought an install without a change in your code. The user sees no prompt, and the
  advertising id is still never read. Android has no such token.
  - **To turn it off:** use the Apple Ads switch in the dashboard (Integrations → Apple
    Ads), or pass a `collect` set without `appleSearchAdsToken`. A `collect` set is exact, as
    before: it wins over the switch, so an app that already passes one sees no change.
  - **App Store privacy answers:** include Advertising Data (linked to the user, for analytics
    and developer advertising). The SDK's privacy manifest now declares it, which takes a new
    native build. The SDK itself uses none of it for tracking. If you connect an ad network in
    the dashboard, check your App Store answers for that too.
  - **On the first launch:** to prevent the SDK from reading or sending the token even then, pass
    `collect` without `appleSearchAdsToken`. The dashboard switch takes effect once the SDK
    receives the setting. Before then, the SDK may send a token, which the server discards when the
    switch is off.
  - By default only a new install sends the token. A phone that had the app before sends none, also
    when an update brings the SDK or this version. When a new install's token was not ready at the
    first launch, a later launch sends it.
  - On iOS 16.1 to 16.5 reading the token resets SKAdNetwork conversion values set before it. There
    only the first try of a new install reads it, unless `collect` names it.
- **`onLinkClick` gets links in the order they were opened.** Before, each arrived when its own
  details did, so a slow launch link could send the app back after a later tap. Once the SDK has
  started, a link from `handleUrl` waits its turn too; `handleUrl` itself still returns as soon as
  that link is ready.
- **A link waits up to about 4 seconds for its details** (before, 30), then reaches `onLinkClick`
  with `linkResolution` null, so route such a link by its `slug` or open a default screen.
  `resolveLink` is unchanged.
- **`initialize()` no longer waits for the launch link's details**, so it can resolve before the
  link reaches `onLinkClick`. If your app takes the end of `initialize()` as "no link came", change
  that: subscribe before `initialize()`, as before, or read `getInitialLink()`.
- **`flush()`, `logout()` and `dispose()` wait for a send already on its way**, as in the
  Flutter SDK. Before, they returned at once. On a very slow network this can take over a
  minute, so don't hold your sign-out screen for `logout()`.
- **`logout()` forgets the customer at once**, so an event tracked right after it, without
  awaiting it, no longer carries the old customer.
- **A first launch waits up to 2.5 seconds for the app settings** (before, 1.5), and a slower
  answer is now saved instead of given up.

### Added

- `AdtoSdkConfig.appleAdsToken`, also in `diagnostics().serverConfig`.

### Fixed

- **The iOS privacy manifest did not list all that the SDK sends.** New in it: Coarse Location (the
  place AdTo finds from the IP address; the SDK never asks for the location), Product Interaction,
  Other Diagnostic Data and Other Data Types. Your app's events (Other Usage Data) are now marked as
  linked to the user. Device ID and User ID now also name App Functionality. The SDK sends nothing
  new, but compare your App Store privacy answers with the list.
- **A tap could go unclaimed when the answer to the first registration was lost.** The server
  answers a later try with its first verdict and does not read what came with that try. A store
  referrer, copied link or Meta referrer that only the later try had is now claimed after it, in
  one claim that the server reads as it reads a registration.
- **An answer that is not AdTo's, such as one from a proxy or gateway on the way, could end the
  registration of an install or lose a late store referrer or Apple Ads token.** A 2xx without an
  install id counted as AdTo's, and so did a 404 without AdTo's request id for a late referrer or
  token. All are now sent again, a late one at a later launch.
- **The dashboard's pasteboard switch did not count at the first `setEnabled(true)`.** An app that
  starts with `enabled: false` read the pasteboard before it had the dashboard's settings, so with
  the switch off an iPhone could still show the paste question. The install now waits for the
  settings, for at most 2.5 seconds and only when none are saved, as a start with collection on
  does, so the new Apple Ads switch counts there too. `setEnabled` itself does not wait. An app that
  passes a `collect` set was not affected.
- **A blank advertising id or one of zeros was sent as a real one** when `advertisingIdProvider`
  returned it. It now counts as limited: the install carries `ad_tracking_limited: true` and no id.
- **A `collect` set without `deviceTier` did not stop the device id after a `dispose()`** when an
  earlier `initialize()` in the same run of the app had read it: events, link opens and
  `getAttributionData()` still named it.
- **A Wi-Fi sign-in page could take or discard events.** An answer that is not AdTo's (it has no
  `x-request-id`) counted as sent when it was a 2xx, and dropped the batch when it was a 4xx. The
  events now stay queued for the next send. A refusal by AdTo still drops them.
- **A failed send of events was repeated for every new event.** From 20 waiting events on, each
  one sent the batch again: 60 events without a connection made 41 requests. After a send that
  failed and is to be repeated, new events now wait for the next 30-second send. `flush()` still
  sends at once.
- **A link that arrived while the SDK was starting was lost.** It is now delivered after the
  launch link.
- **A listener missed the launch link when the app also called `getInitialLink()` early.** While
  the SDK starts, `getInitialLink()` now waits for the start to take the link in, so listeners
  get it too.
- **A no and then a yes while events were on their way** left the new events waiting up to 30
  seconds. They now go as soon as that send ends.
- **A purchase whose `revenue` was NaN or infinite was sent** without an amount. It now tracks
  nothing, with a warning when debug logging is on.
- **`dispose()` while the SDK was starting broke the next `initialize()`**, as React's StrictMode
  does in development: both starts failed and the SDK stayed off. `dispose()` now ends the first
  start, whose promise resolves. An `initialize()` during a `dispose()` waits for it instead of
  being refused; if `dispose()` is called again meanwhile, that start rejects and the SDK stays off.
- **An answer to a request sent before an opt-out could register the install again** after a
  later yes.
- **Android: `initialize()` never finished when the app started without a screen** (a background
  push) until the user opened the app.
- **App settings that arrived after `setEnabled(false)` were saved.** They are now ignored.
- **Android: the Samsung Galaxy Store referrer was never read.** The SDK asked for class names
  that Samsung's library does not have. This concerns only apps that add the store's library. A
  Galaxy Store that refuses the read ends it as `error` without affecting the app, and a slow
  one does not hold the main thread.
- **Android: release builds with R8 lost the Samsung and Xiaomi referrers.** Code shrinking (on
  by default in Expo SDK 58) removed the classes the SDK looks up by name in both store
  libraries. The package now ships the keep rules; apps change nothing. This concerns only apps
  that add the store's library.
- **Android: a referrer without AdTo's click could win over the one that has it.** When stores
  answer differently, a referrer that names a click now wins; before, the later install time
  alone decided.
- **`language` could differ from what the phone's browser reports**, which works against
  matching an install to the link tap before it. On iOS an app without the phone's language sent
  the one the app fell back to (an Arabic phone reported `en_…`); it now sends the phone's first
  language, or the app's own language setting. On Android, Hebrew, Indonesian and Yiddish were
  sent with old codes (`iw`, `in`, `ji`), and some locales carried a suffix such as `_#Hans`.
  Both platforms now write it as the Flutter SDK does (`zh_Hans_CN`). Part of this fix is in
  the Swift and Kotlin code, so ship a new native build: a JavaScript-only (OTA) update on an
  older binary does not include it.
- **An opt-out that could not be saved kept the queued events**, which the next launch sent.
  `setEnabled(false)` now clears them even when it rejects because the choice could not be saved,
  and the next launch forgets the customer, so the same `identify` is sent again.
- **Android: a store that was slow on the first launch was not asked again.** When the store that
  installed the app has not answered (`timeout`, `service_unavailable` or `error`), later
  launches read again, at most five times.
- **A link pasted with `AdtoPasteButton` was never claimed** when `setEnabled(false)` and then
  `setEnabled(true)` came while the first registration was on its way, and the paste after them.
  It is now claimed when that registration is answered.
- **On an account with several apps, `createLink` and `createReferralLink` made the link for the
  oldest one.** Both now send `package_name` and `platform`. When the dashboard has that package
  name or bundle ID, a new link belongs to the app that made it; otherwise it still goes to the
  oldest app. `appId` still wins.
- **`diagnostics()` said that a link host the user had chosen by hand opens the browser.** On
  Android its links open the app, on that phone only, unless opening supported links is turned
  off for the app, and the warning now says so.

## [1.2.0] - 2026-12-25

**Ship a new native build with this update.** Part of the consent fix is in the Swift and Kotlin
code. A JavaScript-only (OTA) update on an older binary does not include it.

### Changed

- **`setEnabled(false)` is now an opt-out: it discards instead of holding.** The queued events,
  held link reports, customer, last link open and previous screen are discarded. Until
  `setEnabled(true)`, `identify`, `logout` and the track calls do nothing, and links reach
  `onLinkClick` as parsed but are neither reported nor resolved. Turning collection on again
  sends nothing from before or during the opt-out, so call `identify` again. Before, the SDK kept
  what was queued and recorded new events, and sent both later.
- **Before the first consent answer, events are still held** (`enabled: false`). A yes sends
  them. A no now discards them. An `identify` the same as the latest queued one is not queued
  again.
- **`setEnabled` can reject** with an `AdtoError` of type `configuration`, so handle the error.
  `setEnabled(false)` rejects when the choice could not be saved or the queued events could not
  be cleared. Collection stays off, and `setEnabled(true)` rejects until `setEnabled(false)`
  succeeds. `setEnabled(true)` over a saved choice that cannot be read first clears the stored
  events, and rejects if it cannot. Calls are ignored until the queue cleanup succeeds.
- A `setEnabled` that rejects holds for the current run of the app only. If the answer was not
  saved, or the stored events were not cleared before a yes, the next launch reads the previous
  choice again: after a saved yes it collects and sends what is queued. Call `setEnabled` again
  until it succeeds, and at every start-up.
- Under a saved opt-out, `initialize` discards what an earlier launch or an older SDK left, and
  rejects if it cannot.
- **The npm listing names Firebase Dynamic Links.** The package's description and keywords on
  npm and GitHub now say it is a Firebase Dynamic Links alternative.

### Added

- `identify()` takes an optional `gender` (`'female'` or `'male'`, type `AdtoGender`). Any other
  value is not sent.
- `identify()` takes an optional `signInMethod` (type `AdtoSignInMethod`): how the customer
  signed up or signed in, one of `'email'`, `'google'`, `'apple'`, `'facebook'`, `'github'`,
  `'phone'`, `'guest'` or `'other'`. The default, `'unknown'`, is not sent, and any other value
  counts as unknown.
- Neither is sent unless the app passes it, and updating the SDK alone sends no extra
  `identify`.

### Fixed

- Nothing waiting on a read, a retry or a link lookup is sent after an opt-out: event batches,
  clicks, opens, install retries, claims and clock-correction resends.
- A saved consent choice that cannot be read is no longer taken for no choice. The SDK sends
  nothing until it can read it, or until the app calls `setEnabled`. It reads again when the app
  next comes to the foreground, and warns even with debug logging off. A `logout` made meanwhile
  is applied once it can be read.
- A saved state file cut short gives the choice it still names. One that names none, or is valid
  JSON of the wrong shape, stays off until `setEnabled` is called, so call it at start-up with
  your consent manager's answer. An app without a consent manager calls `setEnabled(true)`
  when `isEnabled()` is false and nobody opted out.
- Android: a state file is only ever replaced whole. When the rename fails, the write fails
  instead of writing over the file.
- The Android library's version matched an older release; it is now the package's.
- **Late listeners can receive the launch link.** If no one is listening, the latest valid
  link that opened the app waits up to 60 seconds for the first `onLinkClick` listener.
  A newer click takes precedence even if it resolves first. `getInitialLink()` consumes only
  the click it returns, `handleUrl()` clicks are never replayed, and `dispose()` cancels pending delivery.
  Route on the listener or on what `getInitialLink()` returns, not both: a listener that was
  already subscribed receives the click and `getInitialLink()` returns it as well.
- **A response whose body stalls no longer hangs the SDK.** The request timeout covers the body
  as well as the headers. With `expo/fetch`, the default from Expo SDK 56, a server or proxy that
  sent the headers and then nothing left `initialize`, `flush`, `logout` and `dispose` pending,
  on Android with no limit.
- **A cold-start link the `url` event delivers before `getInitialURL()` answers is one open**: one
  click, one app open and one `onLinkClick`, where there were two of each.
- **Two `flush` calls in the same turn send one batch.** Both sent it, and the events queued while
  it was on its way were removed without being sent. A queue full at its 1000 events no longer
  loses unsent ones during a send either.

## [1.1.0] - 2026-12-14

### Added

- **A URL per platform for phones without the app.** `AdtoLinkFields` (`createLink`,
  `updateLink`) takes `iosRedirectUrl` and `androidRedirectUrl`, and `AdtoLink` and
  `AdtoRoutingRule` read them. On create, omitting a platform URL leaves its link-level
  override unset unless `redirectUrl` supplies it. On update, omission keeps the saved URL
  unless the shorthand supplies it, and `''` clears it. A matching rule can provide its own
  URL, with unset fields using the link's values.
- Objects built by hand as `AdtoLink` or `AdtoRoutingRule` must include `iosRedirectUrl` and `androidRedirectUrl`, using `null` for unset URLs.
- **`countedAs`** on the install verdict says what the install counts as in AdTo's reports:
  `install`, `reinstall` or `update`. A reinstall after a long absence (the periods are set per
  app on AdTo) counts as a new install: `countedAs` reads `install` while `isReinstall` stays
  `true`. `null` from a server that does not send it.

### Deprecated

- **`redirectUrl`**, the one URL both platforms shared. In `AdtoLinkFields` it still sends
  `redirect_url`, which the server reads as both platforms' URL (a platform given its own URL in
  the same call keeps it). `AdtoLink.redirectUrl` and `AdtoRoutingRule.redirectUrl` are always
  `null`. Read the two new fields. The next major version will remove `redirectUrl`.

## [1.0.0] - 2026-12-08

First release. react-native-adto is the React Native and Expo SDK for AdTo, the hosted
deep-link and install-attribution service: the same contract as `flutter_adto`, held to the
same golden fixtures, with the Flutter SDK's native readers shared as source.

- **Wrong phone clocks**: a phone whose clock is a minute or more off signs its calls, and sends
  its events' times, on the server's clock, learned from the `Date` header of the API's answers. A
  call the server refused for the clock (`stale_timestamp`) is sent once more on it; link opens and
  clicks from such phones are no longer lost.
- **Opens**: `onLinkClick` and `getInitialLink()` for universal links, App Links, custom schemes
  (named by `adto_l`) and custom link domains; the cold-start link once per process, relaunches from
  the Android recents screen ignored, OAuth and social-login callbacks never reported or emitted.
  `handleUrl` for links tapped inside the app. `clickParams.query` carries the link's own query
  parameters (`?product=camera`), on a warm open and after a deferred install alike. A link open reports the URL's `adto_*` and `utm_*`
  values only.
- **Deferred install attribution**: one idempotent registration per install (persisted attempt
  id, bounded retries with `Retry-After`, a backup-excluded sentinel checked against the package's
  first-install time); the Play, Huawei, Samsung, Xiaomi and vivo referrers, Meta's on-device
  referrer, the iOS pasteboard (domain-checked, cleared only after a credit, read off the main
  thread so iOS's paste alert never freezes the app) and Apple Search Ads;
  late claims; `onAppInstalled`, `currentAppInstall`, `getAttributionData()` with the server's
  verdict (`matchSource`, `matchConfidence`, `routing`, `deepLink`, `clickParams`, fraud flags,
  and `network`: the ad network that has the install, such as Apple Ads, with its ad in `touch`).
  The install carries the UTC offset in minutes and, with the device tier, the dark mode and
  reduce motion settings, and on iOS only the text size and Increase Contrast.
- **Events**: `identify`, `trackConversion` (store transactions, refunds, StoreKit 2
  `appStoreJws`), `trackEvent`, `trackScreenView` and `trackNavigation` for React Navigation and
  Expo Router (screen views stay out of event totals), a durable on-device queue with
  `client_event_id`s, `flush`, `logout`. One device ping a day marks the device active for the
  retention read-out.
- **Consent**: `AdtoConfig.enabled` and `setEnabled` (persisted): no request of the SDK's own
  until consent, events held on the device, the launch link reported on consent.
- **Privacy**: `AdtoConfig.collect` names what a build collects; no advertising id unless the app
  passes `advertisingIdProvider`; the iOS privacy manifest is bundled; every call is HMAC-signed.
- **Setup**: an Expo config plugin for Associated Domains, App Links intent filters and the URL
  scheme (idempotent, options checked), `diagnostics()` against the dashboard's record of the app,
  `AdtoPasteButton` (iOS 16+ `UIPasteControl`).
- **Errors**: a network `AdtoError` keeps what the request failed with as `cause` (`fetch`'s
  `TypeError` when the phone has no connection), so an app can tell a phone that is offline from
  a fault worth reporting; `getAttributionData()` rejects with one when the request fails before
  the server answers, and the verdict is unknown then, not organic.
- **Documentation**: `doc/api-reference.md`, and `llms.txt` in the package for AI coding agents.
- **Slow Android phones**: the device id and hardware reads get as long as the install referrer
  read beside them already waits (`installReferrerTimeoutMs`, 5 s by default) where they had
  1.5 s. On real installs of the Flutter SDK, which shared the limit, about 2 % of Android
  installs timed out on a slow first launch and arrived with no device id and no model.
- **An install that fails at the first launch is tried again in the same session**, after 30
  seconds and then longer waits (the last, 10 minutes, repeats). After a failed connection (no
  network, a timeout) it is also tried at once when the app comes back to the foreground or a
  queued event goes through; a server that answered with a 5xx, 408 or 429 keeps the waits, and a
  longer `Retry-After`, so waiting phones never hammer it. A refusal the same request would meet
  again (any other 4xx) waits for the next launch. Later launches keep trying until the install is
  14 days old, however many tries that takes; another try's claim holds a relaunch off for 90
  seconds, and a retry in the same session reuses the first-launch pasteboard read. On real
  installs of the Flutter SDK, which tried again only at the next launch while `identify` and
  events went through on their own queue, about 1.5 % of one app's customers had no install.
- **An event batch with no install id waits for the install**: before the install is registered,
  a batch first waits, at most 45 seconds, for an install try that is in flight or due, so
  `identify` carries the install id. `flush()`, `logout()` and `dispose()` can take that long in
  that case.
- **`previous_error` on a retried install registration**: why the try before it failed —
  `timeout`, `dns`, `tls`, `connection`, `http_<status>` with the server's error code
  (`http_401:stale_timestamp`), `interrupted` (the app was closed first) or `other`. A short word,
  never an error's text. React Native's `fetch` names no cause for a failed request, so a launch
  without a connection reports `connection`.
- **An app open on a later launch carries the device id**, read the way the daily ping reads it,
  and left out when `collect` turns the device tier off. It came from a copy that only the first
  launch's install registration filled, or a click report that ran first, so an in-app link
  (`handleUrl`) on a later launch sent the open with its install id but no device id. On real
  installs of the Flutter SDK, which had the same gap, 27 of 38 opens arrived with no device id.
