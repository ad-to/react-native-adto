# Changelog

All notable changes to react-native-adto are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - unreleased

First release. react-native-adto is the React Native and Expo SDK for AdTo, the hosted
deep-link and install-attribution service: the same contract as `flutter_adto`, held to the
same golden fixtures, with the Flutter SDK's native readers shared as source.

- **Opens**: `onLinkClick` and `getInitialLink()` for universal links, App Links, custom schemes
  (named by `adto_l`) and custom link domains; the cold-start link once per process, relaunches from
  the Android recents screen ignored, OAuth and social-login callbacks never reported or emitted.
  `handleUrl` for links tapped inside the app. A link open reports the URL's `adto_*` and `utm_*`
  values only.
- **Deferred install attribution**: one idempotent registration per install (persisted attempt
  id, bounded retries with `Retry-After`, a backup-excluded sentinel checked against the package's
  first-install time); the Play, Huawei, Samsung, Xiaomi and vivo referrers, Meta's on-device
  referrer, the iOS pasteboard (domain-checked, cleared only after a credit) and Apple Search Ads;
  late claims; `onAppInstalled`, `currentAppInstall`, `getAttributionData()` with the server's
  verdict (`matchSource`, `matchConfidence`, `routing`, `deepLink`, `clickParams`, fraud flags).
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
- **Documentation**: `doc/api-reference.md`, and `llms.txt` in the package for AI coding agents.
- **Slow Android phones**: the device id and hardware reads get as long as the install referrer
  read beside them already waits (`installReferrerTimeoutMs`, 5 s by default) where they had
  1.5 s. On real installs of the Flutter SDK, which shared the limit, about 2 % of Android
  installs timed out on a slow first launch and arrived with no device id and no model.
