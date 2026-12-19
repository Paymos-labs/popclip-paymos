# Paymos Checkout for PopClip

Official [PopClip](https://www.popclip.app/) extension repository for [Paymos](https://paymos.io/) — open verified Paymos Checkout invoice links, inspect Paymos invoice IDs and currency amounts, and redact Paymos credentials locally on macOS.

## Privacy & Trust Guarantees

- **100% offline & local:** Zero `network` entitlements, zero `script` entitlements, zero shell scripts, and zero telemetry. Selected text never leaves PopClip's local sandbox.
- **Unminified, reviewable source:** The packaged extension in [`source/PaymosCheckout.popclipext/`](source/PaymosCheckout.popclipext/) contains only readable TypeScript (`Config.ts` and `paymos-core.ts`) plus `Readme.md`.
- **Fail-closed URL validation:** Accepts only canonical `https://checkout.paymos.io/invoice/<id>` and `https://pay.paymos.io/i/<id>` URLs (or bare `inv_<id>` IDs normalized to `https://checkout.paymos.io/invoice/<id>`). Rejects credentials (`@`), ports, query strings, fragments, percent-encoding, traversal, extra path segments, and embedded API/webhook secrets.

## Features

| Action | Trigger | What it does |
| --- | --- | --- |
| **Open Paymos Checkout** | `https://checkout.paymos.io/invoice/<id>`, `https://pay.paymos.io/i/<id>`, or bare `inv_<id>` | Validates strictly and opens the canonical Checkout URL in your browser (`⌥` copies the normalized URL; `⇧` opens in a background tab). |
| **Inspect Paymos** | Checkout URL, `inv_<id>`, or supported Paymos currency amount (e.g. `47.00 USD`, `10.50 USDT`, `0.025000 XAUT`, `5000 JPY`, `12.500 KWD`) | Shows an offline summary of invoice URL, asset type (4 stablecoins `USDT`, `USDC`, `USD1`, `DAI`; gold-backed `XAUT`; or 45 ISO 4217 fiat currencies with exact minor units), and deposit/withdrawal network status across 13 mainnet networks (`NEAR` and `SUI` are deposit-only; 11 networks support withdrawals). |
| **Redact Paymos Secrets** | `pk_live_*`, `pk_test_*`, `sk_live_*`, `sk_test_*`, `rk_live_*`, `rk_test_*`, `rs_live_*`, `rs_test_*`, `whsec_*`, `HMAC-SHA256 ...`, or `X-Webhook-Signature` | Replaces sensitive credentials locally (paste-in-place with clipboard restore or copy) without false positives on identifiers like `orders_test_`, `users_live_`, or `Park_test_`. |

## Installation

### From the PopClip Extensions Directory

Install **Paymos Checkout** directly from the [PopClip Extensions Directory](https://www.popclip.app/extensions/).

### From Source (macOS)

1. Clone this repository:
   ```bash
   git clone https://github.com/Paymos-labs/popclip-paymos.git
   ```
2. Double-click `source/PaymosCheckout.popclipext` in Finder (requires PopClip 2026.8.1 / build `6221` or later).

## Repository Layout

```text
popclip-paymos/
├── popclip-directory.yaml              # PopClip Extensions Directory manifest
├── source/
│   └── PaymosCheckout.popclipext/
│       ├── Config.ts                   # PopClip module extension (zero entitlements)
│       ├── paymos-core.ts              # Pure offline URL, currency & secret-redaction helpers
│       ├── Readme.md                   # Directory listing documentation + Changelog
│       └── _test.ts                    # PopClip CLI harness test (excluded from .popclipextz)
├── lib/
│   └── paymos-conformance.ts           # Standalone Paymos HMAC request & webhook reference
├── tests/
│   ├── fixtures/contract.json          # Canonical 20-vector Paymos conformance contract
│   ├── popclip-runtime-harness.mjs     # Isolated sandboxed PopClip runtime mock for Node CI
│   ├── validate-directory.mjs          # PopClip Directory schema, limits & hygiene validator
│   └── paymos.test.mjs                 # Extension + 20/20 contract vector test suite
├── tsconfig.json                       # Strict @popclip/types check for source/
├── tsconfig.conformance.json           # Strict Node typecheck for lib/
├── SECURITY.md
└── LICENSE
```

## Development & Verification

```bash
npm ci
npm run typecheck   # Checks source/ strictly against @popclip/types and lib/ against node
npm run validate    # Validates popclip-directory.yaml, Config.ts header, limits & Readme.md
npm test            # Runs sandboxed extension tests + all 20/20 contract.json vectors
```

On macOS with PopClip installed, you can also run the native PopClip CLI test harness:

```bash
cd source/PaymosCheckout.popclipext
/Applications/PopClip.app/Contents/MacOS/PopClip run _test.ts test
```

## About Paymos

[Paymos](https://paymos.io/) is a custodial crypto payment processor with unified double-entry merchant balances per asset, accepting 4 stablecoins (`USDT`, `USDC`, `USD1`, `DAI`) and gold-backed `XAUT` across 13 mainnet deposit networks (11 withdrawal networks; `NEAR` and `SUI` are deposit-only) with 1.0% standard incoming processing (down to 0.3% on request for high-volume merchants) and 0% Paymos withdrawal commission (disclosed subsidised network fee only).

- [Paymos Overview](https://paymos.io/docs/overview)
- [Supported Currencies & Networks](https://paymos.io/docs/supported-currencies)
- [Webhooks & Verification](https://paymos.io/docs/webhooks/verify)
- [Testing & Sandbox](https://paymos.io/docs/testing)
- [Pricing](https://paymos.io/pricing)

## License

MIT License — Copyright (c) 2026 Paymos Labs. See [LICENSE](LICENSE).
