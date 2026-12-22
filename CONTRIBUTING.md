# Contributing to ADAMANT Messenger PWA

Issues and pull requests are welcome.
When contributing, prioritize security, privacy, decentralization, and compatibility with the existing ADAMANT protocol and user data.

Organization-wide issue forms, labels, and pull request conventions are maintained in [Adamant-im/.github](https://github.com/Adamant-im/.github).
AI agents working in this repository follow [AGENTS.md](AGENTS.md).

## Development Setup

Recommended environment:

- Node.js `>=24.15.0`
- npm `>=12`

Clone and run the app locally:

```bash
git clone --recursive https://github.com/Adamant-im/adamant-im.git
cd adamant-im
corepack enable npm
npm install
npm run dev
```

Start a local HTTPS dev server with hot reload:

```bash
npm run dev-https
```

`npm run https` is kept as a shortcut for the same flow.

## Common Commands

| Task                                    | Command                    |
| --------------------------------------- | -------------------------- |
| Start local development                 | `npm run dev`              |
| Start local HTTPS development           | `npm run dev-https`        |
| Start localnet development on `0.0.0.0` | `npm run dev:localnet`     |
| Start testnet development               | `npm run dev:testnet`      |
| Start Tor-mode development              | `npm run dev:tor`          |
| Build production PWA                    | `npm run build`            |
| Build testnet PWA                       | `npm run build:testnet`    |
| Build Tor PWA                           | `npm run build:tor`        |
| Preview production build                | `npm run serve`            |
| Preview testnet build                   | `npm run serve:testnet`    |
| Build Electron app                      | `npm run electron:build`   |
| Run Electron in development             | `npm run electron:dev`     |
| Preview Electron production build       | `npm run electron:serve`   |
| Prepare Android build assets            | `npm run android:prebuild` |
| Open Android Studio project             | `npm run android:open`     |
| Run Android app on device/emulator      | `npm run android:run`      |

## Validation

Baseline validation for non-trivial changes:

```bash
npm run lint
npm run typecheck
npm run test -- --run
```

Useful additional checks:

```bash
npm run build
npm run test:e2e
```

When changes affect schema-driven artifacts:

```bash
npm run schema:generate
npm run wallets:types:generate
```

When changes affect wallet metadata, the wallet generator, or generated network configuration:

```bash
npm run wallets:data:check
npm run build:testnet
npm run build:tor
```

## Wallet Metadata and Network Configuration

### Wallet metadata synchronization

`npm run wallets:data:generate` explicitly refreshes the committed wallet metadata and generated
assets from one `adamant-wallets` branch. It selects the source from the current PWA branch:

| Current PWA branch                     | `adamant-wallets` source |
| -------------------------------------- | ------------------------ |
| `master`                               | `master`                 |
| `dev`                                  | `dev`                    |
| Any topic branch, including `hotfix/*` | `dev`                    |
| Detached HEAD                          | `dev`                    |

Pass `dev` or `master` after `--` to override the automatic selection for a maintenance workflow:

```bash
npm run wallets:data:generate -- master
```

Use this explicit `master` override when a production hotfix branch must consume production wallet
metadata. The override applies only to `wallets:data:generate`; `wallets:generate` is a command chain
and does not forward trailing arguments to its data step

Other explicit source branches are rejected before the submodule is updated. Each generator run
uses one branch for all shared wallet data, icons, and network configs

Regular `npm run dev` and `npm run build` commands do not update `adamant-wallets`; they use the
generated JSON and assets already committed to this repository. `npm run dev` starts only the local
Vite server on `localhost:8080` and does not trigger the remote `pwa-dev` deployment

### Generated wallet files and the pinned revision

The `adamant-wallets` submodule revision recorded in a PWA commit is the pinned metadata revision of
that commit. Running `wallets:data:generate` on `master` pins a revision of `adamant-wallets/master`;
on `dev`, topic branches, and detached HEAD it pins a revision of `adamant-wallets/dev`. Every build
uses the files generated from the revision pinned in the commit being built.

The generator writes these files:

- `src/lib/constants/cryptos/data.json` is the complete coin metadata snapshot, including the base,
  `testnet`, and `tor` sections. Coin properties and the developer wallet metadata screen read it,
  while node and service clients never take endpoints from it.
- `src/components/icons/cryptos/*.vue` contains the coin icons
- `src/config/<variant>.json` contains the runtime network configuration of every coin with
  `createCoin: true`: `explorer`, `explorerTx`, `explorerAddress`, `nodes`, and `services`

Each network configuration variant starts from a fresh copy of the base metadata and applies the
complete selected override. Nested objects are merged, while arrays such as endpoint lists replace
the base array as a whole. Resolving one variant never changes the input of another variant.

| Variant   | Override  | Network                                                              |
| --------- | --------- | -------------------------------------------------------------------- |
| `mainnet` | None      | Mainnet                                                              |
| `testnet` | `testnet` | ADM testnet nodes, IPFS nodes, and explorer; other coins use mainnet |
| `tor`     | `tor`     | Mainnet through onion node and service endpoints                     |

Variants are named after networks rather than Vite modes. Branches differ only in the pinned
metadata revision: `mainnet.json` on `dev` comes from `adamant-wallets/dev`, and on `master` it
comes from `adamant-wallets/master`.

`npm run wallets:data:check` rebuilds every generated file in memory from the pinned revision and
fails when a committed file is changed, missing, or unexpected. It does not fetch, write files, or
move the submodule, so the submodule must be checked out at the pinned revision without local
metadata changes:

```bash
git submodule update --init adamant-wallets
npm run wallets:data:check
```

When the check fails without an intended metadata update, for example after a generator change,
regenerate the files from the pinned revision instead of syncing a branch:

```bash
npm run wallets:data:generate -- --pinned
```

### Build modes and network isolation

Each build bundles exactly one network configuration. The Vite mode selects it in
`vite-config/plugins/networkConfigPlugin.ts`, and an unsupported mode fails while the build
configuration is resolved, before anything is bundled.

| Target            | Commands                                                                             | Vite mode     | Network configuration |
| ----------------- | ------------------------------------------------------------------------------------ | ------------- | --------------------- |
| PWA               | `npm run dev`                                                                        | `development` | `mainnet.json`        |
| PWA               | `npm run build`, `npm run serve`                                                     | `production`  | `mainnet.json`        |
| PWA testnet       | `npm run dev:testnet`, `npm run build:testnet`, `npm run serve:testnet`              | `testnet`     | `testnet.json`        |
| PWA Tor           | `npm run dev:tor`, `npm run build:tor`                                               | `tor`         | `tor.json`            |
| Electron          | `npm run electron:dev`                                                               | `development` | `mainnet.json`        |
| Electron          | `npm run electron:build:prepare`, `npm run electron:build`, `npm run electron:serve` | `production`  | `mainnet.json`        |
| Capacitor Android | `npm run android:prebuild`, `npm run android:build`                                  | `production`  | `mainnet.json`        |
| Unit tests        | `npm run test`                                                                       | `test`        | `mainnet.json`        |

The `development` and `production` modes change build behavior, such as minification and developer
tooling, but bundle the same `mainnet.json`.

Electron and Capacitor Android support only the `development` and `production` modes and have no
separate testnet or Tor target. The `tor-testnet` mode is intentionally unsupported for every target
because the `tor` override describes mainnet endpoints and must not be combined with `testnet`.

A build also fails before bundling when `src/config` contains a JSON file that the generator does
not create, such as a restored `production.json`. Deployment scripts must select the network with
the Vite mode instead of replacing configuration files.

Every `vite build` also inspects the emitted bundle and fails when:

- The bundle includes a generated network configuration other than the selected one
- The final emitted runtime configuration differs from the generated file for any marked path/value
  URL pair, or the final chunk does not expose the marked configuration
- A required runtime coin, explorer field, healthcheck object, node list, or service list is
  missing, empty, or malformed
- A Tor node or service endpoint, including an alternative IP endpoint, is not an onion address
- A Tor ADM explorer link is not an onion address
- A mainnet or testnet node or service endpoint is an onion address
- Mainnet and testnet share an ADM node, IPFS node, or ADM explorer origin
- A node, service, or explorer URL is not a valid HTTP(S) URL

Third-party explorer links are user navigation targets rather than network endpoints, so the Tor
configuration keeps the clearnet BTC, DASH, DOGE, and ETH explorer links inherited from the base
metadata, while the ADM explorer links stay on onion hosts. Because `data.json` carries the complete
metadata snapshot, a plain text search of any bundle also finds endpoints of other networks; the
build gate marks the emitted runtime network configuration and inspects the final shipped chunk
instead.

### Deployment build paths

| Deployment                                        | Branches        | Vite mode    | Network configuration |
| ------------------------------------------------- | --------------- | ------------ | --------------------- |
| GitHub Pages and Massa DeWeb                      | `master`        | `production` | `mainnet.json`        |
| Pull request previews on Surge                    | Pull requests   | `production` | `mainnet.json`        |
| Vercel and server-side web deployments            | `master`, `dev` | `production` | `mainnet.json`        |
| Surge testnet and its HTTP mirrors                | `master`, `dev` | `testnet`    | `testnet.json`        |
| Server-side Tor build of `master`                 | `master`        | `tor`        | `tor.json`            |
| Server-side Tor build of `dev` (`tor-dev`)        | `dev`           | `tor`        | `tor.json`            |
| Electron and Capacitor Android workflow artifacts | `master`, `dev` | `production` | `mainnet.json`        |

Pull request previews are built and deployed by different workflows, because the build runs the code
of the pull request. `preview.yml` builds it without any secrets. `preview-deploy.yml` and
`preview-teardown.yml` use the Surge token, always run from the default branch, and never execute
anything from the pull request. So changes to these two take effect only after they are merged.
Pull requests from forks are built but not deployed.

The Quality workflow runs `npm run wallets:data:check` for pull requests and pushes to `dev` and
`master`. GitHub Actions workflows that deploy or package the app run it again before building, so
they cannot publish a commit whose generated files drift from the pinned metadata.

Drift depends only on the commit, so deployments outside GitHub Actions, such as Vercel and the
server-side builds, do not repeat the check and do not need the submodule. Mode validation and the
bundle gate still run inside their Vite builds. Server-side Tor builds use `npm run build:tor`, or
`vite build` with `--mode tor`.

### CSP hardening

Production builds inject a CSP meta policy that blocks JavaScript `eval` and `Function` constructors
on every static hosting target. `wasm-unsafe-eval` remains narrowly enabled for the bundled
secp256k1 WebAssembly module.

The policy intentionally allows HTTP(S) and WebSocket connections, images, and media from arbitrary
origins so user-configured and self-hosted nodes keep working. This is broader than a fixed ADAMANT
domain allowlist, while script execution is substantially narrower.

Static meta policies cannot enforce `frame-ancestors`, so every host that can send response headers
also sends the policy as a header, extended with `frame-ancestors 'none'`. `PWA_SECURITY_HEADERS` in
`vite-config/plugins/cspHardeningPlugin.ts` is the single source of truth for these headers:

- `vercel.json` sends them on every Vercel host. Only `dev.adamant.im` and team preview hosts add `report-uri /api/csp-report`; production hosts do not report, because a report carries the page URL, and app URLs contain chat partner addresses
- `deploy/nginx/security-headers.conf` sends them on server-side and self-hosted builds, including onion services
- Electron sends its own renderer policy from `src/electron/main.js`

Contract tests in `vite-config/plugins/securityHeaders.spec.ts` fail when `vercel.json` or the nginx
snippet differ from the source. Browsers enforce every delivered policy, so a header that differs
from the build's meta policy silently narrows it. Server operators must reinstall the nginx snippet
whenever it changes.

The build fails if an emitted JavaScript chunk contains a direct `eval` or `Function` call or a
simple assignment that aliases the `Function` constructor. The runtime CSP also blocks dynamic
execution through indirect forms. Keep runtime dependencies compatible with this gate instead of
adding `unsafe-eval`.

#### Verifying deployed CSP

The deployment matrix lives in `vite-config/plugins/cspDeploymentCheck.ts`. For every target the
check requires:

- An HTML entry document with the strict meta policy
- Module scripts served with a JavaScript MIME type and without `eval` or `Function` constructors. An SPA fallback that answers a missing module with `index.html` fails the check
- On hosts that send headers, the shared header set from `PWA_SECURITY_HEADERS` and a header policy that matches the build's meta policy plus `frame-ancestors 'none'`
- CSP reporting only where it is intended: `report-uri` to the same-origin `/api/csp-report` on reporting hosts, no reporting directives or reporting headers anywhere else

`cspDeploymentCheck.spec.ts` covers these rules without a network. The live checks only read public
pages, but they depend on third-party hosts, so they are opt-in:

```bash
ADM_LIVE_DEPLOYMENTS=1 npm run test -- --run vite-config/plugins/cspDeployments.env.spec.ts
ADM_LIVE_DEPLOYMENTS=1 npm run test:e2e -- tests/e2e/production-csp.live.spec.ts
```

The Playwright check opens every target in Chromium and requires the login screen without module
loading errors or CSP violations. A host that injects its own content, such as a Massa DeWeb
provider label, declares the violations it causes in `expectedViolations`; any other violation
fails. To run the same browser check against a local production build:

```bash
npm run build
npx vite preview --config vite-pwa.config.ts --host 127.0.0.1 --port 4174
ADM_PRODUCTION_BUILD_URL=http://127.0.0.1:4174/ npm run test:e2e -- tests/e2e/production-csp.live.spec.ts
```

Onion services need Tor, so check them from a Tor-enabled host:

```bash
curl --socks5-hostname 127.0.0.1:9050 -sS -D - -o /dev/null http://<onion-address>/
```

## Playwright Smoke Checks

Install Chromium and WebKit for local e2e runs:

```bash
npm run test:e2e:install
```

Run the smoke suite:

```bash
npm run test:e2e
```

Tests explicitly marked with the `@long-running` tag are skipped by default. Use
`longRunningTestTitle()` to mark tests whose observed runtime exceeds the configured threshold,
then include them explicitly:

```bash
npm run test:e2e -- --perform-long-running
```

Change the threshold in
`tests/e2e/helpers/longRunning.ts` (`LONG_RUNNING_TEST_THRESHOLD_MS = 40_000`) and reassess the
tagged tests when updating it.

Run with extended artifacts:

```bash
npm run test:e2e:detailed
```

Open the latest HTML report:

```bash
npm run test:e2e:report
```

## Desktop and Android Notes

Run Electron locally:

```bash
npm run electron:dev
```

Force legacy Chrome extension-based Vue DevTools inside Electron:

```bash
ELECTRON_USE_CHROME_DEVTOOLS_EXTENSION=true npm run electron:dev
```

Keep DevTools open while suppressing noisy Chromium logs in terminal:

```bash
npm run electron:dev
```

Disable log suppression and show full Chromium/Electron internals:

```bash
ELECTRON_SUPPRESS_CHROMIUM_LOGS=false npm run electron:dev
```

Build Electron packages:

```bash
npm run electron:build
```

Build a macOS arm64 app and notarize it:

```bash
npm run electron:build:mac:arm64:notarize
```

Preview the Electron production build:

```bash
npm run electron:serve
```

### macOS signing and notarization (local/CI)

The macOS CI workflow builds, signs with a `Developer ID Application` certificate, notarizes,
and staples the Electron app and DMGs using Strategy 1 (re-enabled in 4.12.2; verify the first
post-merge `Build Electron [Mac]` run before removing the fallback below).

For earlier releases without a notarization ticket (such as 4.12.1), if you trust the source and
have verified the download, try opening the app once. Then go to
**System Settings → Privacy & Security → Open Anyway** and confirm the exception for that app.
See [Apple's Gatekeeper instructions](https://support.apple.com/en-us/102445).

Local notarization is available through the opt-in npm scripts. The notarization hook
(`scripts/electron/notarize.cjs`) and stapling hook (`scripts/electron/staple.cjs`) support
three authentication strategies:

1. Apple ID + app-specific password
2. Keychain profile (`xcrun notarytool store-credentials`)
3. App Store Connect API key

Supported environment variables:

```bash
# Common
APPLE_NOTARIZE=true

# Strategy 1 (Apple ID)
APPLE_ID=...
APPLE_APP_SPECIFIC_PASSWORD=...
APPLE_TEAM_ID=...

# Strategy 2 (Keychain profile)
APPLE_KEYCHAIN_PROFILE=...
# optional
APPLE_KEYCHAIN=...

# Strategy 3 (App Store Connect API key)
APPLE_API_KEY=/absolute/path/to/AuthKey_XXXXXXXXXX.p8
APPLE_API_KEY_ID=XXXXXXXXXX
# optional for team keys
APPLE_API_ISSUER=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

Local builds can store these variables in `electron-builder.env.local` or `electron-builder.env` and the hook will load them automatically.
For Apple ID strategy, `APPLE_APP_PASSWORD` is also accepted as an alias for `APPLE_APP_SPECIFIC_PASSWORD`.

Code-signing for `electron-builder`:

```bash
# local identity in Keychain
CSC_NAME="Developer ID Application: <Company> (<TEAM_ID>)"

# or CI/base64 P12
CSC_LINK=...
CSC_KEY_PASSWORD=...
```

Android builds require:

- JDK 21
- Android SDK Platform 37
- Android Studio 2026.1.4 or later to open the project

Capacitor 9 supports Android 8.0 (API 26) and later. The `android:*` npm scripts turn off Capacitor
CLI telemetry. Set `CAP_TELEMETRY_DISABLED=1` yourself when running `npx cap` directly.

Prepare and open Android project:

```bash
npm run android:prebuild
npm run android:open
```

Build and sign Android app:

```bash
cp capacitor.env.example capacitor.env
npm run android:build
```
