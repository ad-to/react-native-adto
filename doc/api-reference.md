<!-- The API reference of react-native-adto. tool/gen_llms.mjs builds llms.txt from it, and the
     docs site publishes it as react-native/api-reference. Change it with the public API. -->

# react-native-adto API reference

Everything below is exported by `react-native-adto`. The default export is `Adto`, the SDK's single instance (a `AdtoSdk`). Methods throw `AdtoError` on failure; a method called before `initialize` throws a `configuration` error. Times are `Date` objects, absent values `null`.

## AdtoConfig

```ts
type AdtoConfig = {
  apiKey: string;
  baseUrl?: string;
  linkRootDomain?: string;
  linkDomains?: string[];
  enableDebugLogging?: boolean;
  installReferrerProvider?: () => Promise<string | null>;
  installReferrerTimeoutMs?: number;
  collect?: AdtoCollection[];
  advertisingIdProvider?: () => Promise<AdtoAdvertisingId | null>;
  fbAppId?: string;
  persistDeviceId?: boolean;
  enabled?: boolean;
  environment?: AdtoEnvironment;
};
```

| Member | Default | Meaning |
|---|---|---|
| `apiKey` | required | An SDK key (`adto_pub_…`, dashboard Settings → SDK keys). Never ship the account key (`adto_…`): it can delete links. |
| `baseUrl` | `https://api.adto.app` | The API base. |
| `linkRootDomain` | `adto.app` without `baseUrl`, else the `baseUrl` host | The root tenant link hosts hang off: `{username}.<root>/{slug}`. |
| `linkDomains` | `[]` | The account's custom link domains (`go.yourbrand.com`). The SDK also learns the active one from the server. |
| `enableDebugLogging` | `false` | Log what the SDK does with `console.log`. |
| `installReferrerProvider` | none | Android: a custom source for the Play install referrer instead of the SDK's native readers. |
| `installReferrerTimeoutMs` | `5000` | Android: how long the first-launch registration waits for the store referrer; a later answer is sent as a late claim. |
| `collect` | dashboard settings | What this build collects (see `AdtoCollection`). A set is exact: what it leaves out is never collected. |
| `advertisingIdProvider` | none | Reads the IDFA (after ATT) or the GAID for an app that wants it on the install; the SDK itself never reads it. |
| `fbAppId` | the dashboard's | Facebook App ID for Meta's on-device install referrer (Android). |
| `persistDeviceId` | `true` | iOS: keep the IDFV in the Keychain so a reinstall keeps its device id. |
| `enabled` | `true` | Whether collection is on before the app calls `setEnabled`. `false` waits for consent (see `setEnabled`). |
| `environment` | none | `'live'` or `'test'`: the environment this build's key should belong to; `diagnostics()` warns about the other. |

`type AdtoCollection = 'deviceTier' | 'pasteboard' | 'oemReferrers' | 'appleSearchAdsToken' | 'adId'`

| Value | What it sends | Apple privacy | Google Play Data safety |
|---|---|---|---|
| `deviceTier` | Device id (IDFV / `ANDROID_ID`), model, manufacturer, CPU, OS build, screen, connectivity, carrier; the text size and Increase Contrast settings (iOS only), dark mode and reduce motion (iOS and Android); a device ping on the first start of each day (the server keeps one row per device per day) | Device ID (analytics and app functionality, linked); Product Interaction; Other Data Types | Device or other IDs; App activity |
| `pasteboard` | A copied AdTo link that names a click, read once at first launch | None (no required-reason API); iOS 16+ shows the paste alert | None; Android 12+ shows the clipboard notice |
| `oemReferrers` | The Huawei, Samsung, Xiaomi and vivo store referrers (Android) | Not applicable | None of its own |
| `appleSearchAdsToken` | The AdServices attribution token (iOS 14.3+), on by default; no IDFA, no prompt. Off with the Apple Ads switch in the dashboard (Integrations → Apple Ads) or a `collect` set without it | Advertising Data (analytics and developer advertising, linked; the SDK itself does not use it for tracking) | Not applicable |
| `adId` | The id from `advertisingIdProvider` | Device ID, linked and used for tracking; the ATT prompt | Advertising ID; the `AD_ID` permission |

Without `collect`: the device tier on, the Apple Ads token, the pasteboard and OEM referrers as set on the dashboard (else the token on, the pasteboard on iOS only, OEM referrers on), the advertising id only with a provider.

To prevent the SDK from reading or sending the token even on the first launch, pass `collect` without `appleSearchAdsToken`. The dashboard switch takes effect once the SDK receives the setting. Before then, the SDK may send a token, which the server discards when the switch is off. By default only a new install sends the token; a phone that had the app before does so only when `collect` names it.

The iOS privacy manifest declares everything the SDK can send, all of it linked to the user. The SDK itself uses none of it for tracking. If you connect an ad network in the dashboard, check your App Store answers for that too. Beside the types in the table:

- **Always:** Coarse Location (the country, region and city that the server finds from the IP address; the SDK never asks for the location), Product Interaction (the install, opened links, screen views), Other Diagnostic Data (how often the install was sent and why the last try failed) and Other Data Types (the app and OS version, language, time zone and install dates; with the device tier also the model, screen, network type and display settings).
- **When your app passes them:** User ID, Name, Email Address, Phone Number and Other Data Types (the gender and sign-in method) in `identify`, User ID also in `createReferralLink`, Purchase History in `trackConversion`, and Other Usage Data in `trackEvent`.

`type AdtoAdvertisingId = { id: string | null; limited?: boolean }`: a limited id is never sent; the install carries `ad_tracking_limited: true` instead. A blank id or one of zeros counts as limited, whatever `limited` says.

## Lifecycle

| Member | Signature | Notes |
|---|---|---|
| `initialize` | `initialize(config: AdtoConfig): Promise<void>` | Reads the SDK's state, registers the install on the first launch (once per install), reports the link that opened the app and listens for links (one that arrives while the SDK starts is delivered after the launch link). Resolves once the launch link is on its way, without waiting for its details, and, on the first launch, after the install registration's first try. A launch with no saved app settings waits up to 2.5 seconds for them; a later answer is still saved. A registration try that fails is tried again later in the session (after a wait, 30 s and then longer; after a failed connection also when the app comes back to the foreground or once a queued event goes through, while a server's 5xx, 408 or 429 keeps the waits and a longer `Retry-After`) and on later launches, until the install is 14 days old; a retry says why the try before it failed, in `previous_error`. A second call rejects; a failed call can be retried. A call during a `dispose()` waits for it, and rejects if `dispose()` is called again meanwhile. |
| `dispose` | `dispose(): Promise<void>` | Stops listening and the install retries, and flushes once (which can wait for a send already on its way or an install try, as `flush` does); queued events stay on disk. During a start it ends that start: its `initialize` resolves and the SDK is off. `initialize` can be called again at once, as React's StrictMode does. |
| `diagnostics` | `diagnostics(): Promise<AdtoDiagnostics>` | Compares this build with the dashboard's record: bundle ID or package, the iOS URL scheme in `CFBundleURLTypes`, the lines for Apple's ad reports in `Info.plist` once their setup has begun, Android App Links verification of each link host, the key's environment. Never blocks the SDK. |

## Links that open the app

| Member | Signature | Notes |
|---|---|---|
| `onLinkClick` | `onLinkClick(listener: (click: AdtoLinkClick) => void): AdtoSubscription` | Subscribe before `initialize()` to receive every open. With no listener, only the latest valid system click waits up to 60 seconds from resolution for the first listener. Delivery is asynchronous and happens once. Listeners get links in the order they arrived: a link waits up to about 4 seconds for its details, then is delivered without them (`linkResolution` is null), and a later link waits its turn. A newer click supersedes an older one. `dispose()` cancels pending delivery. |
| `getInitialLink` | `getInitialLink(): Promise<AdtoLinkClick \| null>` | Returns the latest click for the launch URL, or null for an Android relaunch from recents. Route on this result or listen with `onLinkClick`. While the SDK starts, it waits until the start has taken the launch link, so a listener already subscribed gets it too. A later listener will not receive the returned click again. |
| `handleUrl` | `handleUrl(url: string): Promise<AdtoLinkClick \| null>` | Returns the click for an in-app tap and reports an open. Current listeners receive the click once, after the links that arrived before it. It is never replayed to a later listener. Returns null for a non-AdTo URL or an auth callback. |
| `onAppInstalled` | `onAppInstalled(listener: (verdict: AdtoAppInstallResponse) => void): AdtoSubscription` | The install verdict on the first launch (later, when its first try failed and a retry went through), again when a late signal upgrades it. A late subscriber gets the current verdict at once. |
| `currentAppInstall` | `readonly currentAppInstall: AdtoAppInstallResponse \| null` | The verdict this process received. |
| `getAttributionData` | `getAttributionData(): Promise<AdtoAppInstallResponse \| null>` | The verdict this process received, else pulled from the server by device id (device tier) or install id. Null when the server knows no install for this device. Rejects with an `AdtoError` of type `network` when the request fails before the server answers (no connection, the 30-second timeout): the verdict is unknown then, not organic, so ask again later. |
| `willShowPasteboardPrompt` | `willShowPasteboardPrompt(options?: { collect?: AdtoCollection[] }): Promise<boolean>` | Whether this launch's pasteboard read would show the iOS 16+ paste alert, so the app can explain it first. Callable before `initialize`. Always false on Android. |

`type AdtoSubscription = { remove(): void }`

Link URLs the SDK recognises: `https://{username}.{root}/{slug}`, `{baseHost}/r/{username}/{slug}`, a custom link domain `https://{domain}/{slug}`, any custom-scheme URL carrying `adto_l={username}/{slug}` (the host and path are then the app's own route), and, for development, `adto://{username}/{slug}` and `https://localhost:3000?user={username}/{slug}`. OAuth and social-login callbacks (`fb<id>://`, `com.googleusercontent.apps.…`, anything carrying `access_token` or `id_token`) are never reported or emitted.

## Link management

| Member | Signature | Notes |
|---|---|---|
| `createLink` | `createLink(input: { slug: string; appId?: string } & AdtoLinkFields): Promise<AdtoLink>` | Needs an SDK key with links:write. Sends the app's package name or bundle ID. When the dashboard has it, the link belongs to the app that made it; otherwise, on an account with several apps, it goes to the oldest one. `appId` wins. |
| `updateLink` | `updateLink(slug: string, fields: AdtoLinkFields): Promise<AdtoLink>` | An omitted field keeps its value; `''` clears it. |
| `getLinks` | `getLinks(options?: { limit?: number; cursor?: string }): Promise<AdtoLinkPage>` | One page, newest first. |
| `getLink` | `getLink(slug: string): Promise<AdtoLink>` | |
| `deleteLink` | `deleteLink(slug: string, options?: { permanently?: boolean }): Promise<void>` | The link's history stays unless `permanently`. |
| `createTempLink` | `createTempLink(input?: { target?: string; slug?: string; ttlSeconds?: number; ogTitle?: string; ogDescription?: string; ogImageUrl?: string }): Promise<AdtoTempLink>` | `ttlSeconds` defaults to 900. |
| `updateTempLink` | `updateTempLink(slug: string, fields: { target?: string; ogTitle?: string; ogDescription?: string; ogImageUrl?: string }): Promise<AdtoTempLink>` | |
| `getTempLink` | `getTempLink(slug: string): Promise<AdtoTempLink>` | |
| `deleteTempLink` | `deleteTempLink(slug: string, options?: { permanently?: boolean }): Promise<void>` | |
| `resolveLink` | `resolveLink(username: string, slug: string): Promise<AdtoLinkResolution>` | Public, unsigned. A paused or expired link rejects with `link_paused` / `link_expired`. |
| `createReferralLink` | `createReferralLink(input: { customerId: string; campaign?: string }): Promise<AdtoLink>` | The customer's referral link, created on first use. Sends the app's package name or bundle ID. When the dashboard has it, a new link belongs to the app that made it; otherwise, on an account with several apps, it goes to the oldest one. On the invited user's device, `install.link?.referrerCustomerId` (in `onAppInstalled` and `getAttributionData()`) names the customer; a reinstall (`install.isReinstall`) never records a referral. |

`AdtoLinkFields`: `target`, `metadata`, `iosDeepLinkPath`, `androidDeepLinkPath`, `iosRedirectUrl`, `androidRedirectUrl`, `redirectUrl` (deprecated), `fallbackUrl`, `ogTitle`, `ogDescription`, `ogImageUrl`, `label`, `campaign`, `adgroup`, `creative` (all optional). `iosRedirectUrl` and `androidRedirectUrl` are where an iPhone or iPad, and an Android phone, without the app go instead of the store; each platform uses its own. On create, an omitted platform URL leaves the link-level override unset. On update, omission keeps the saved value and `''` clears it. In both calls, the deprecated `redirectUrl` supplies a value for each omitted platform URL when sent.

## Events

| Member | Signature | Notes |
|---|---|---|
| `identify` | `identify(input: { customerId: string; name?: string; email?: string; phone?: string; gender?: AdtoGender; signInMethod?: AdtoSignInMethod }): Promise<void>` | Names the user; later events carry the id until `logout()`. The first identify of a new user on a fresh install is their signup lead. An identify with the same fields as the last one is skipped; before the first consent answer, one the same as the latest queued is skipped. Ignored after `setEnabled(false)`. Pass `name`, `email` and `phone` whenever the app has them: the dashboard's Customers page shows and searches them. `gender` is `'female'` or `'male'`: the customer's gender, sent to Meta with the customer's other details. `signInMethod` is how the customer signed up or signed in, for example `'google'`; `'unknown'`, the default, is not sent, and any other value counts as unknown. |
| `trackConversion` | `trackConversion(conversion: AdtoConversion): Promise<void>` | A purchase, renewal, refund or cancel. With `transactionId` and `store`, one purchase reported twice counts once; a refund subtracts, a cancel counts nothing. A `revenue` of NaN or infinity (a price that did not parse) tracks nothing. |
| `trackEvent` | `trackEvent(eventName: string, data?: object): Promise<void>` | A custom event; `data` becomes its metadata. |
| `trackScreenView` | `trackScreenView(name: string, params?: Record<string, unknown>): Promise<void>` | A screen the app showed, outside every event total; the dashboard lists the screens people reached after a link opened the app, and each customer's and install's app sessions with their screens. The name is cut to 200 characters (an empty one sends nothing); `params` keeps strings (cut to 256), finite numbers and booleans. Carries the previous screen reported. |
| `trackNavigation` | `trackNavigation(ref: NavigationRefLike \| null \| undefined, options?: ScreenTrackingOptions): AdtoSubscription` | Reports every screen a React Navigation or Expo Router container shows: after 350 ms on top (`debounceMs`), once per screen in a row, by route name (`nameOf`), with only the params `captureParams` names. |
| `flush` | `flush(): Promise<void>` | Sends up to 100 queued events now (otherwise at 20 events or every 30 s; after a send that failed and is to be repeated, new events wait for the next 30-second send, while this call still sends at once); while a batch is on its way, waits for that one instead. Before the install is registered, the batch first waits, at most 45 seconds, for an install try that is in flight or due, so it can carry the install id. |
| `logout` | `logout(): Promise<void>` | Forgets the customer id, at once for the calls that follow, then flushes (which can wait for an install try, as `flush` does). Events already tracked keep the id. While the saved consent choice cannot be read, the logout is recorded and applied once it can (see `setEnabled`). |
| `setEnabled` | `setEnabled(enabled: boolean): Promise<void>` | Collection consent, persisted; until the app first calls it, `AdtoConfig.enabled` decides. Before that first call, `enabled: false` holds events (`identify` too) on the device for up to seven days and up to ten link reports in memory; `true` sends them and registers the install if it never ran. With no app settings saved yet, that registration waits up to 2.5 seconds for them, so the dashboard's pasteboard and Apple Ads switches count; the call itself does not wait. `false` is an opt-out: collection stops at once, the choice is saved (tried twice), then the queued events, the held link reports, the customer, the last link open and the previous screen are discarded. Until `true`, `identify`, `logout` and the track calls do nothing, links reach `onLinkClick` as parsed but are neither reported nor resolved, and the SDK starts and repeats no request of its own (one already sent can finish). `true` after that sends nothing from before or during the opt-out; call `identify` again. Rejects with an `AdtoError` of type `configuration` when the opt-out could not be saved, or was saved but the queued events could not be cleared: collection stays off in this process, and `true` rejects until a `false` succeeds. The queued events are cleared also when the opt-out could not be saved. The unsaved opt-out itself is lost on restart: the next launch reads the previous choice again (after a saved yes it collects). A saved opt-out is finished by the next `initialize`, which rejects if the clearing fails again. A saved choice that cannot be read (a read error) is not taken for no choice: the SDK is off as after `false`, but what is stored is neither sent nor cleared, and it reads again when the app next comes to the foreground (unless `setEnabled` has been called) and on the next launch. A file that is not valid JSON (a write cut short) gives the choice it still names; one that names none (an empty file), or is valid JSON of the wrong shape, is corrupt and stays off on every launch until `setEnabled` is called, so call it at start-up with the answer your consent manager holds. A warning is printed even with `debug` off. Either answer replaces an unreadable choice, and once it is saved, nothing stored before it is sent. `true` first clears the stored events: collection stays off and calls are ignored until the queue cleanup succeeds (await it), and if the clearing fails it rejects with a `configuration` error, stays off and can be called again. That holds for this process only: the saved choice and the queued events stay on the device, and the next launch reads that choice again. The app's own calls (`createLink`, `resolveLink`, …) are not affected. |
| `isEnabled` | `isEnabled(): Promise<boolean>` | The app's last `setEnabled` choice, else `AdtoConfig.enabled` (`true` by default); `false` while the saved choice cannot be read and the app has not called `setEnabled`. |

`AdtoConversion`: `revenue` (required, ≥ 0), `currency`, `eventName` (default the transaction type), `productId`, `transactionId`, `originalTransactionId` (a renewal or refund names its first purchase), `store` (`'app_store' | 'play'`), `purchaseType` (`'one_time' | 'subscription'`), `quantity`, `appStoreJws` (iOS: a StoreKit 2 `jwsRepresentation`; the server verifies it and takes the transaction id, price and currency from it), `transactionType` (`'purchase' | 'refund' | 'cancel'`, default `'purchase'`), `metadata`.

`type AdtoGender = 'female' | 'male'`

`type AdtoSignInMethod = 'unknown' | 'email' | 'google' | 'apple' | 'facebook' | 'github' | 'phone' | 'guest' | 'other'` (`email` is email and password)

`NavigationRefLike` is structural: `addListener('state', callback)`, `getCurrentRoute()` and optionally `isReady()`, as React Navigation's and Expo Router's container refs have. The SDK depends on neither library. `ScreenTrackingOptions`: `debounceMs` (350), `captureParams` (none), `nameOf` (`route.name`; null skips the route).

The SDK queues events durably (at most 1000, batches of 100, an event over 32 KB dropped) and sends each once at least; every event carries a `client_event_id`, so a resent batch is stored once. Events also carry the customer id, the time on the device clock (on the server's clock when the phone's is a minute or more off, see below), this process's session and the link that last opened the app.

## Link models

`AdtoLink`: `id`, `slug`, `target` (null when the link follows its app's fallback URL), `url`, `appId`, `clickCount`, `createdAt`, `updatedAt`, `metadata`, `ogTitle`, `ogDescription`, `ogImageUrl`, `iosDeepLinkPath`, `androidDeepLinkPath`, `iosRedirectUrl`, `androidRedirectUrl`, `redirectUrl` (deprecated), `fallbackUrl`, `label`, `campaign`, `adgroup`, `creative`, `referrerCustomerId`, `iosTapToStore`, `mobileInterstitial`, `appendClickId` (null follows the app's setting), `routingRules` (`AdtoRoutingRule[]`: `name`, `countries`, `languages`, `percent`, `startsAt`, `endsAt`, `target`, `iosRedirectUrl`, `androidRedirectUrl`, `redirectUrl` (deprecated), `fallbackUrl`, `iosDeepLinkPath`, `androidDeepLinkPath`; a rule that sets one platform's URL leaves the other on the link's own), `templateId`, `utmSource`, `utmMedium`, `utmCampaign`, `utmTerm`, `utmContent`, `externalId`, `expiresAt`, `expiredUrl`, `disabledAt`, `disabledReason`, `archivedAt`, `deletedAt`.

`AdtoLinkPage`: `links`, `nextCursor` (pass to `getLinks({ cursor })`; null on the last page), `hasMore`.

A null platform URL on `AdtoLink` leaves that link-level override unset. A null platform URL on a matching rule uses the link’s URL. In both models, the deprecated `redirectUrl` is null from servers that return per-platform URLs. Older servers can return the shared URL.

`AdtoTempLink`: `id`, `slug`, `target`, `url`, `expiresAt`, `createdAt`, `ttlSeconds`, `ogTitle`, `ogDescription`, `ogImageUrl`, `expiredUrl`, `disabledAt`, `disabledReason`, `archivedAt`, `deletedAt`.

`AdtoLinkResolution`: `id`, `slug`, `target`, `url`, `type` (`'permanent' | 'temporary'`), `createdAt`, `clickCount`, `expiresAt`, `ttlSeconds`, `metadata`, `iosDeepLinkPath`, `androidDeepLinkPath`.

`AdtoLinkClick`:

| Field | Type | Meaning |
|---|---|---|
| `originalUrl` | `string` | The URL that opened the app (`'unknown'` when the platform reported an error). |
| `slug`, `username` | `string` | The link; `'unknown'` when the URL is not an AdTo link. |
| `receivedAt` | `Date` | When it reached the SDK. |
| `error` | `AdtoError \| null` | Why it could not be processed. |
| `linkResolution` | `AdtoLinkResolution \| null` | The link as the server describes it, when it resolved. |
| `inApp` | `boolean` | Passed to `handleUrl`. |
| `clickParams` | `AdtoClickParams \| null` | The `adto_*` values and the own parameters (`query`) of `originalUrl`. |
| `queryParameters` | `Record<string, string>` | Every query parameter of `originalUrl`, unfiltered. After a deferred install the app's own keys are in `clickParams.query`. |

`AdtoClickParams`: `deepLink` (`adto_deeplink`: the in-app route; on a warm open the raw value), `label`, `campaign`, `adgroup`, `creative`, `tracker`, and `query`: the URL's own parameters (`?product=camera&ref=u_1`), data a share adds to a link, there after the install too. `query` leaves out `adto_*`, `utm_*` and `_ch` / `_ipad` / `_ref`, takes a repeated key at its first valid value (the pairs in URL order), keeps at most 20 keys and 2 KB, drops a key over 64 or a value over 256 characters, and is `null` when none is left; a warm open reads it from the opened URL with the server's rules. On a `medium`-confidence install (`matched: false`) it is on `routing.clickParams` instead.

`isResolved(click)`: whether the click resolved with no error.

## Install models

`AdtoAppInstallResponse`:

| Field | Type | Meaning |
|---|---|---|
| `matched` | `boolean` | An AdTo link is credited with the install. |
| `type` | `string` | `'non-organic'` or `'organic'`. |
| `matchSource` | `string \| null` | `referrer`, `clipboard`, `meta_referrer`, `apple_search_ads`, `fingerprint`, … |
| `matchConfidence` | `string \| null` | `guaranteed`, `high`, `medium` or `low`. |
| `referrerSource` | `string \| null` | The store whose referrer matched. |
| `username`, `slug` | `string \| null` | The credited link. |
| `installId` | `string \| null` | The install's id. |
| `clickedAt` | `Date \| null` | When the credited link was tapped. |
| `link` | `AdtoAppInstallLink \| null` | `slug`, `target`, `url`, `createdAt`, `metadata` of a credited permanent link, and `referrerCustomerId`: the customer whose referral link brought the install, else null (set by the server from the link, never from the tapped URL). |
| `customParameters` | `object \| null` | The permanent link's metadata. |
| `clickParams` | `AdtoClickParams \| null` | The credited click's `adto_*` values and own parameters (`query`). |
| `deepLink` | `string \| null` | The route to open. |
| `routing` | `AdtoDeferredRoute \| null` | A medium-confidence candidate to route to without credit: `username`, `slug`, `deepLink`, `clickParams`, `confidence`, `clickedAt`. |
| `fraudFlags` | `string[]` | Fraud rules the install tripped. |
| `installState` | `string \| null` | `install`, `reinstall` or `update`. |
| `countedAs` | `string \| null` | What the install counts as in AdTo's reports: `install`, `reinstall` or `update`. A reinstall after a long absence reads `install` while `isReinstall` stays `true`. |
| `isReinstall` | `boolean` | |
| `replayed` | `boolean` | The server returned the stored verdict of a retried registration. |
| `claim`, `claimReason` | `string \| null` | A late claim's outcome (`upgraded`, …). |
| `appleSearchAds` | `AdtoAppleSearchAds \| null` | `status` (`pending` until Apple answers), `attribution`, `campaignId`, `adGroupId`, `keywordId`, … |
| `network` | `AdtoAdNetwork \| null` | The ad network that has the install; `null` while none was asked (Apple Ads is asked when the SDK sends the AdServices token). |
| `lastOpen` | `AdtoAppOpen \| null` | The link that last re-opened the app: `username`, `slug`, `clickId`, `openedAt`. |

`AdtoAdNetwork` says which ad network has the install, in one shape for every network: `status` is `'pending'` until every network asked has answered, then `'resolved'`, and `touch` is the ad behind the install when a network has it, else `null` (an AdTo link has the install, or nobody does). A network has it only when no AdTo link is credited (`matched` is false) and the install is not an app update; `matched` and `type` keep their meanings, so an install Apple Ads has reads `matched: false`, `type: 'organic'`. A credited link keeps the install whatever a network answers later, and a later claim that credits a link takes it from the network.

`AdtoAdNetworkTouch`:

| Field | Type | Meaning |
|---|---|---|
| `network` | `string` | `'apple_ads'` or `'meta'` |
| `kind` | `string` | `'click'` (the user tapped the ad) or `'view'` (the user saw it) |
| `touchedAt` | `Date \| null` | When, as the network reports it; Apple sends a time only when the user allowed tracking, Meta always |
| `campaignId`, `adGroupId`, `adId` | `string \| null` | The network's ids as text (Apple's numbers, Meta's 18-digit ids exactly). On Meta the campaign is the Ads Manager campaign, the ad group the ad set, the ad the ad |
| `campaignName`, `adGroupName`, `adName` | `string \| null` | The names, when the network reports them: Meta does, Apple sends none (`null`) |
| `publisher`, `placement` | `string \| null` | Where the ad ran and the place in it, when the network says: Meta's app (`'instagram'`, `'facebook'`, `'messenger'`, `'whatsapp'`, `'audience_network'`) and placement (`'instagram_reels'`, `'instagram_stories'`, `'status'`…); `null` from Apple |
| `claimId` | `string \| null` | The network's own id for its claim; none from Apple or Meta |

`status`, `network` and `kind` are strings kept as sent, not closed unions: a later server adds networks and kinds, and this version parses them.

## App settings

`AdtoSdkConfig` (the dashboard's settings, as `diagnostics()` returns them): `appId`, `fbAppId`, `oemStoreReferrers`, `appleAdsToken` (the Apple Ads switch, `true` when the server does not say), `appleAdReports` (whether the account wants Apple's ad reports on iOS, `true` when the server does not say), `appleAdReportsEndpoint` (the address that `Info.plist` should name for them, `null` until their setup has begun; only for the hint to the developer), `readClipboardOnInstall`, `iosTapToStore`, `iosAppScheme`, `androidAppScheme`, `iosBundleId`, `androidPackage`, `linkHosts`, `username`, `environment`, `cacheSeconds`.

`AdtoDiagnostics`: `serverConfig` (null when the server could not be reached), `warnings` (`string[]`), `ok`.

`type AdtoEnvironment = 'live' | 'test'`

## Errors

`class AdtoError extends Error`: `message`, `type` (`'api' | 'network' | 'configuration' | 'linkResolution' | 'unknown'`), `statusCode`, `code` (the server's stable reason, e.g. `invalid_request`, `conflict`, `rate_limited`), `requestId` (quote it when reporting a problem), `details` (every field of the server's error object, plus `retry_after_ms` when the server asked for a back-off), `cause` (for a `network` error, what the request failed with: the error `fetch` rejected with, such as a `TypeError` when the phone has no connection; `undefined` when the SDK's own timeout ended the request, and for every other type).

## Components

`AdtoPasteButton`: Apple's `UIPasteControl` (iOS 16+). A tap reads the pasteboard without the system "Allow paste" alert (the tap is the consent); when it holds an AdTo link that names a click, the SDK sends it as a late claim and an upgraded verdict arrives on `onAppInstalled`. Renders nothing on Android, the web and iOS 15.

```ts
type AdtoPasteButtonProps = {
  style?: StyleProp<ViewStyle>; // default 200 × 44
  displayMode?: 'iconAndLabel' | 'iconOnly' | 'labelOnly';
  cornerStyle?: 'capsule' | 'dynamic' | 'fixed' | 'large' | 'medium' | 'small';
  backgroundColor?: string;
  foregroundColor?: string;
  onPaste?: (url: string) => void;
};
```

## Package version

`SDK_VERSION` is the package version. Every signed call sends `x-adto-sdk: react-native-adto/<version>`, which the server stores on installs, events and clicks.

Signed calls carry the time they were made, which the server accepts within 30 minutes of its own. A phone whose clock is a minute or more off (a wrong time zone, a time set by hand) learns the server's time from the `Date` header of the API's answers and signs on it, and its events' times go on it too. A call the server refused for the clock (`stale_timestamp`) is sent once more on the server's time, within the call's own timeout, and a link report only while collection is on; an event batch waits for the queue's next send instead. Each event's times move by the gap known when it was recorded, so a clock changed before the send does not move them. The gap is not stored: each launch learns it again from its first answer.
