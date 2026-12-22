# Dependency security policy

The lockfile is the source of truth for dependency review and CI installation. Dependency changes
must keep the following checks green:

- `npm audit signatures`
- `npm audit --omit=dev --audit-level=high`
- `npm audit --audit-level=high`

`.npmrc` sets a seven-day minimum release age for npm dependency resolution. The Security
workflow runs `node scripts/check-dependency-release-age.mjs` before installation to verify
the publication timestamps of the pinned npm version and every version in the lockfile,
including optional dependencies. Dependabot version updates use a cooldown in
`.github/dependabot.yml` that keeps them behind this cutoff.

## Urgent security updates

A patched release can be younger than seven days when an advisory is already public. Dependabot
security updates also ignore the cooldown. Use a reviewed exception for such a version instead of
disabling the check:

1. Install the patched version with `npm install <package>@<version> --min-release-age=0`
2. Add the exact version to `.github/dependency-release-age-exceptions.json` with the advisory
   that makes the update urgent:

   ```json
   [
     {
       "package": "example-package",
       "version": "1.2.3",
       "advisory": "GHSA-xxxx-xxxx-xxxx",
       "reason": "Patched release for an advisory that affects the runtime bundle"
     }
   ]
   ```

3. Explain in the pull request why waiting for the seven-day cutoff is riskier than the fresh release

An exception covers one exact version and requires a GHSA or CVE identifier. It never covers a
version whose publication time cannot be read. The check fails when an exception does not match
a locked version, and it prints a warning once the version is older than seven days. Remove the
entry at that point.

## Remaining advisory

On 2026-12-22, both the runtime audit (`--omit=dev`) and the full audit reported zero findings. The
previously accepted `glob` 7.2.3 findings are gone, because
[GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) was narrowed to
`>=14.0.0 <14.0.6` on 2026-12-21.

`vue-i18n` 11.5.1 (and `@intlify/core-base`) is inside the affected range
(`>=11.0.0 <11.5.2`) of the medium-severity repository advisory
[GHSA-8372-hg7c-8476](https://github.com/intlify/vue-i18n/security/advisories/GHSA-8372-hg7c-8476)
(published 2026-12-16, not yet reported by `npm audit`). The application mitigates the long-tag
fallback expansion issue because `applyLocale()` in `src/i18n.js` is the only runtime setter for
`i18n.global.locale.value` and normalizes every input through `SUPPORTED_LOCALES` via
`normalizeLocale()`, while `fallbackLocale` is always `'en'` (`VUE_APP_I18N_FALLBACK_LOCALE` is
not exposed by Vite). Because no untrusted locale tag reaches `vue-i18n`, we intentionally wait
for `11.5.2` to pass the seven-day release-age gate (2026-12-23) instead of adding an urgent
exception to `.github/dependency-release-age-exceptions.json`.

Two additional repository advisories are not yet reported by `npm audit`, and their patched
versions are still inside the seven-day release-age quarantine:

- `minimatch` 11.0.13 (dev-only): [GHSA-x3pc-7mcg-p4r2](https://github.com/isaacs/minimatch/security/advisories/GHSA-x3pc-7mcg-p4r2) (medium, fixed in `11.0.14`, published 2026-12-17, eligible from 2026-12-24)
- `js-base64` 3.9.10 (runtime, same behavior as `dev`): [GHSA-x596-vp4f-f58g](https://github.com/dankogai/js-base64/security/advisories/GHSA-x596-vp4f-f58g) (low, fixed in `3.9.11`, published 2026-12-19, eligible from 2026-12-26)

The existing dependency and override ranges already allow both patched versions; refresh the
lockfile once they clear the seven-day gate.

The previously tracked `deepmerge` advisory
([GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4)) was withdrawn upstream on
2026-11-16.

## Security overrides

- `web3-validator` declares Zod 3. The override uses patched Zod 4 to address
  [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
  `web3-eth-abi` uses an updated `abitype` with a Zod 4 peer range. Offline Ethereum tests cover
  RPC validation and ABI encoding/decoding. Web3.js passes a refinement metadata callback that
  Zod 4 no longer accepts. Every failed Web3.js format refinement loses the value and format
  details and is reported as a required parameter. Invalid inputs are still rejected. The renderer
  disables Zod JIT, and the strict CSP build removes the eval probe and both compiler entry points.
  Review both overrides and the build transform on upgrades.
- Electron packaging, EditorConfig, and ESLint tooling use patched `minimatch` 11 (`^11.0.8`) for
  [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249),
  [GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw),
  [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4), and
  [GHSA-hqmv-qgp3-jx75](https://github.com/advisories/GHSA-hqmv-qgp3-jx75).
  `js-beautify` and `workbox-build` use patched `glob` 14 (`^14.0.6`) for
  [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4),
  [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c), and
  [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g).
  Remove each override when its parent adopts a patched range.
- `tar` is overridden to `^8.0.2` together with `@electron/rebuild -> node-gyp@^13.2.0` to address
  the high-severity `tar <= 8.0.1` advisories. `@capacitor/cli` 9 requires `tar` 8 itself, but
  `app-builder-lib` still declares `tar` 7. It only uses file-based `tar.extract`/`tar.create` calls
  compatible with `tar` 8, whereas `node-gyp` 12 used streaming `tar.extract` and required upgrading
  to `node-gyp` 13. Remove both overrides when `electron-builder` adopts `tar` 8 directly.
- `semver@>=6.0.0 <=6.3.1` is overridden to `^6.3.2` (for Babel tooling) and `app-builder-lib`'s
  `semver` is overridden to `^7.8.6` to address
  [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6). Remove each override
  when its parent adopts a patched range.
- `get-uri` uses patched `basic-ftp` 6.2.6 for
  [GHSA-5pm8-86m8-9m6r](https://github.com/advisories/GHSA-5pm8-86m8-9m6r) and
  [GHSA-r4jh-29pc-gfqr](https://github.com/advisories/GHSA-r4jh-29pc-gfqr).
  The development-only path is `@openapitools/openapi-generator-cli -> proxy-agent -> pac-proxy-agent -> get-uri`.
  The client methods used by `get-uri` are compatible. Remove the override when `get-uri` adopts a patched range.

Previously redundant overrides for `validator` (absent from the dependency tree) and
`whatwg-url@17.1.1` (superseded by `>=17.1.2` parent ranges) were removed.

Dependabot monitors npm and GitHub Actions weekly. CodeQL and dependency review publish findings
through GitHub code scanning, while ESLint's security rules catch unsafe JavaScript patterns before
merge.
