[![GitHub Workflow Status (with event)](https://img.shields.io/github/actions/workflow/status/adamant-im/adamant-im/preview.yml)](https://github.com/Adamant-im/adamant-im/actions/workflows/preview.yml) [![GitHub commit activity (branch)](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/Adamant-im/adamant-im/gh-pages/commits.json)](https://github.com/Adamant-im/adamant-im/commits) [![GitHub release (with filter)](https://img.shields.io/github/v/release/adamant-im/adamant-im?color=24bd13)](https://github.com/Adamant-im/adamant-im/releases) [![Static Badge](https://img.shields.io/badge/Slack-brightgreen?logo=slack&logoColor=white&labelColor=fa8f02&color=grey&link=https%3A%2F%2Fjoin.slack.com%2Ft%2Fadamant-im%2Fshared_invite%2Fzt-3n32uqh3-TmTM4qPAKcp3PzrPMtKETQ)](https://join.slack.com/t/adamant-im/shared_invite/zt-3n32uqh3-TmTM4qPAKcp3PzrPMtKETQ) [![Static Badge](https://img.shields.io/badge/Twitter-brightgreen?logo=x&logoColor=white&labelColor=blue&color=grey&link=https%3A%2F%2Ftwitter.com%2Fadamant_im)](https://twitter.com/adamant_im)

# ADAMANT Messenger PWA

ADAMANT Messenger is an open-source decentralized messenger and non-custodial wallet built on the ADAMANT blockchain.
This repository contains the main client for Web, Tor, Android (Capacitor), and Desktop (Electron).

ADAMANT is designed around privacy, censorship resistance, and user custody.
Accounts do not require phone numbers or emails, private keys stay on the user side, and the client can work with distributed nodes instead of a single provider.

> Your ADAMANT passphrase cannot be recovered by developers, support, or infrastructure operators. Store it offline and treat it like a wallet seed phrase.

## Why ADAMANT

- No phone numbers, no emails, no contact-book scraping by default
- End-to-end encrypted messaging using Diffie-Hellman Curve25519, Salsa20, Poly1305, SHA-256, and Ed25519
- Censorship-resistant account model backed by a decentralized blockchain network
- Non-custodial wallets and in-chat crypto transfers with full user-side key control
- Multi-node architecture with failover, self-hostability, and Tor-friendly deployment options

## What This Repository Powers

- Progressive Web App for the public web
- Tor build for users who need stronger network anonymity
- Electron desktop app for macOS, Windows, and Linux
- Capacitor Android app for Android 8.0 and later

## Highlights

- Anonymous onboarding without a phone number or email
- Encrypted chats with blockchain-backed message ordering and authenticity
- Built-in wallets for ADM, BTC, ETH, DOGE, DASH, USDT, USDC, and ERC20 tokens
- In-chat transfers, exchanger flows, and Adelina AI chat integration
- IPFS-based file sharing for attachments and media
- Custom node configuration with health checks and failover
- Open-source, community-driven, and self-hostable by design

## Official Links

| Resource        | Link                                                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Website         | [adamant.im](https://adamant.im)                                                                                                                                          |
| Apps            | [adamant.im/#adm-apps](https://adamant.im/#adm-apps)                                                                                                                      |
| Documentation   | [docs.adamant.im](https://docs.adamant.im)                                                                                                                                |
| Whitepaper      | [adamant-whitepaper-en.pdf](https://adamant.im/whitepaper/adamant-whitepaper-en.pdf)                                                                                      |
| Releases        | [GitHub Releases](https://github.com/Adamant-im/adamant-im/releases)                                                                                                      |
| Media pack      | [media_pack.zip](https://adamant.im/img/media_pack.zip)                                                                                                                   |
| Project profile | [About ADAMANT: Description and Details](https://docs.google.com/document/d/e/2PACX-1vR_SndPoXvRvntay9Pn9A_xbI1n940GvSAENiU5SuYcznFT-6a7X0RqH50vCgJR-QmXPLe1s_1DRtl6/pub) |

### Community PWA Deployments

Mainnet app:

- GitHub Pages auto-build: [adamant-im.github.io/adamant-im](https://adamant-im.github.io/adamant-im/) from `master` only due to GitHub Pages limitations
- Vercel auto-build: [msg2.adamant.im](https://msg2.adamant.im) from `master` on Vercel US
- Server-side auto-build: [msg.adamant.im](https://msg.adamant.im) and [adm.im](https://adm.im) from `master`
- Server-side auto-build: [msgtest.adamant.im](https://msgtest.adamant.im) from `dev`
- Server-side Tor auto-build: <http://adamant6457join2rxdkr2y7iqatar7n4n72lordxeknj435i4cjhpyd.onion> from `master`
- Server-side Tor auto-build: <http://il2fcw65jrrv4au7mtuvodzfwtc6hje6r4ooz7yoqu2jl422b44iofyd.onion> from `dev`
- Vercel auto-build: [dev.adamant.im](https://dev.adamant.im) from the `dev` branch on Vercel US
- Massa DeWeb build: `adm.massa` from `master`, hosted on the Massa blockchain and deployed manually with the `Massa DeWeb` workflow. Public DeWeb providers serve it at [adm.deweb.node-master.fr](https://adm.deweb.node-master.fr)
- GitHub Actions auto-build can also be configured by any user for their own `master` deployment

Testnet app:

- GitHub Actions auto-build in Surge: [msg-adamant-testnet.surge.sh](https://msg-adamant-testnet.surge.sh) from `master`, mirrored at <http://msg-testnet.adamant.im> (HTTP-only for the mirror)
- GitHub Actions auto-build in Surge: [dev-adamant-testnet.surge.sh](https://dev-adamant-testnet.surge.sh) from `dev`, mirrored at <http://dev-testnet.adamant.im> (HTTP-only for the mirror)

## Self-hosted

If you are unable to access [adm.im](https://adm.im) (e.g., due to censorship), you can run a self-hosted instance of ADAMANT Messenger to:

- Increase reliability and decentralization of the ADAMANT Messenger ecosystem
- Help other users access the messenger in countries with strong Internet limitations

We always encourage people to build it from source by following the [development setup](CONTRIBUTING.md#development-setup).

As an option, you can build and deploy the app to GitHub Pages.

Follow the instructions below.

### Enable GH Actions

1. Fork the repository
2. Go to the repository **Settings**
3. Navigate to the **Pages** tab
4. Set the source as **GitHub Actions**

### Run GH Workflow

1. Go to the **Actions** tab
2. Enable workflows
3. Select the **GitHub Pages** workflow
4. Click **Run workflow**
5. Wait until the build succeeds
6. Open ADAMANT Messenger at `username.github.io/adamant-im`

You can as well point your GitHub Pages subdomain to a [custom domain](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site).

### Serve with nginx

To serve your own build from a server, use the files in [`deploy/nginx`](deploy/nginx):

- `security-headers.conf` holds the response headers, including the Content Security Policy, that every ADAMANT deployment sends
- `pwa-site.conf.example` shows a clearnet HTTPS site and a loopback-only onion service backend that use it

Reinstall `security-headers.conf` whenever it changes. Browsers enforce both the header policy and the policy inside the build, so an outdated header can block features of a newer build.

## Linux sandbox

The desktop app runs web content inside the Chromium sandbox, which needs unprivileged user namespaces. Some distributions restrict them, for example Ubuntu 23.10 and later. The app does not turn the sandbox off by itself. If it cannot start, it shows a message that leads here.

The recommended solution is to allow user namespaces for this app only. On a system with AppArmor 4, create `/etc/apparmor.d/adamant-im` with the real path to the AppImage:

```text
abi <abi/4.0>,
include <tunables/global>

profile adamant-im "/path/to/ADAMANT-Messenger.AppImage" flags=(unconfined) {
  userns,
}
```

Then load it:

```bash
sudo apparmor_parser --replace /etc/apparmor.d/adamant-im
```

See [how Chromium describes the restriction](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md) for more details.

If this is not possible, you can run the app without the sandbox. Any vulnerability in the web content or in the engine can then reach your files and other programs, so use it only as a last resort:

```bash
ADAMANT_ALLOW_NO_SANDBOX=1 ./ADAMANT-Messenger.AppImage
```

## Security and Privacy Notes

- Private keys are derived and stored client-side
- Do not log or share passphrases, mnemonic material, or exported private keys
- Treat the browser runtime as potentially hostile and prefer trusted devices
- For stronger network anonymity, use the Tor build or a self-hosted instance

## Contributing

Issues and pull requests are welcome.
See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, commands, validation, wallet metadata and build modes, and desktop and Android packaging.
