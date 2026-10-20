# Security policy

DecTog handles install attribution, API keys and webhook secrets for the apps that use it, so
security reports get priority over everything else.

## Reporting a vulnerability

Please report privately. Do not open a public issue.

- **Preferred:** GitHub's private vulnerability reporting: the **Security** tab of this repository,
  then **Report a vulnerability**.
- **Or email** hello@dectog.com with `SECURITY` in the subject.

Include what you found, how to reproduce it, the affected version or commit, and the impact you
expect. A proof of concept helps; please do not access or modify data that is not yours, and do not
run denial-of-service tests against the hosted service.

## What to expect

| Step | Target |
|---|---|
| Acknowledgement | within 48 hours |
| First assessment and severity | within 5 working days |
| Fix or mitigation for a confirmed high or critical issue | within 30 days, sooner when exploited |

## Scope

In scope: this repository (the TypeScript package, its Kotlin and Swift module, the config plugin),
the server it talks to ([DecTog/dectog](https://github.com/DecTog/dectog)), and the hosted service
at `dectog.com`, `app.dectog.com` and `*.dectog.com`. The native reads are shared with
[DecTog/flutter_dectog](https://github.com/DecTog/flutter_dectog); a report against them covers
both SDKs.

Of particular interest: leaking the API key or device data beyond what the documentation says is
sent, request-signature weaknesses, the SDK acting on a URL that is not a DecTog link (for example
an OAuth callback), collection that continues after `setEnabled(false)`, and pasteboard reads the
documentation does not describe.

Out of scope: findings that need a compromised device or a malicious app on the user's phone, and
reports produced only by automated scanners.

## Dependencies and builds

- The package has no runtime dependencies; `expo`, `react` and `react-native` are peers.
- `package-lock.json` is committed; CI installs with `npm ci` and runs `npm audit`.
- Dependabot proposes updates every week for the package, the example app, the Android module's
  Gradle dependencies and the GitHub Actions; every Action is pinned to a commit SHA.

## Supported versions

DecTog is pre-release and this SDK is not on npm yet. Fixes land on `main`. A supported-versions
table arrives with the first published release.
