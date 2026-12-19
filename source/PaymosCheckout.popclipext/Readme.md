# Paymos Checkout

Local macOS PopClip utility for [Paymos](https://paymos.io/) merchants and developers.

**Privacy & offline guarantee:** This extension requests **zero network entitlements** and **zero shell-script permissions**. Selected text is processed 100% locally inside PopClip's JavaScript sandbox and is never transmitted to Paymos or any third-party server.

## Actions

### 1. Open Paymos Checkout

Appears when you select:

- A hosted Paymos Checkout URL (`https://checkout.paymos.io/invoice/<id>`)
- A Paymos short checkout URL (`https://pay.paymos.io/i/<id>`)
- A bare Paymos invoice ID (`inv_<id>`)

Every candidate is strictly validated before opening:

- Requires `https://` on `checkout.paymos.io/invoice/<id>` or `pay.paymos.io/i/<id>`
- Rejects credentials (`@`), explicit ports, query strings (`?`), fragments (`#`), percent-encoding (`%`), path traversal, extra path segments, and embedded API/webhook secrets
- Normalizes to the canonical `https://checkout.paymos.io/invoice/<id>` URL

**Modifier keys:**

- **Click:** Opens the verified checkout link in your browser (or copies if configured in settings)
- **Hold Option (`⌥`):** Toggles between opening and copying the normalized URL
- **Hold Shift (`⇧`):** Opens in a background tab without switching focus

### 2. Inspect Paymos

Appears when you select a Paymos invoice URL, invoice ID, or supported Paymos currency amount (such as `47.00 USD`, `10.50 USDT`, `0.025000 XAUT`, `5000 JPY`, or `12.500 KWD`).

Displays an offline summary inside PopClip showing:

- Canonical invoice URL
- Currency classification: 4 stablecoins (`USDT`, `USDC`, `USD1`, `DAI`, 2 decimals), gold-backed `XAUT` (6 decimals), or any of Paymos's 45 supported ISO 4217 fiat currencies (0, 2, or 3 minor-unit decimals)
- Network deposit/withdrawal support across all 13 mainnet deposit networks (flagging `NEAR` and `SUI` as deposit-only; 11 networks support withdrawals)

Hold **Option (`⌥`)** to copy the inspection summary instead of displaying it.

### 3. Redact Paymos Secrets

Appears when selected text contains Paymos credentials or signed headers:

- Payment keys & secrets (`pk_live_*`, `pk_test_*`, `sk_live_*`, `sk_test_*`)
- Payout keys & secrets (`rk_live_*`, `rk_test_*`, `rs_live_*`, `rs_test_*`)
- Webhook signing secrets (`whsec_*`)
- `Authorization: HMAC-SHA256 ...` request headers (including partially redacted values)
- `X-Webhook-Signature: t=...,v1=...` webhook headers

Replaces sensitive tokens cleanly before you paste logs into Slack, GitHub issues, or support tickets, while leaving unrelated identifiers such as `orders_test_`, `users_live_`, or `Park_test_` untouched. In editable fields, it pastes in place and restores your previous clipboard; in read-only views (or when holding **Option (`⌥`)**), it copies the redacted text.

## Paymos Documentation

- [Paymos](https://paymos.io/)
- [Documentation Overview](https://paymos.io/docs/overview)
- [Webhooks](https://paymos.io/docs/webhooks)
- [Webhook Verification](https://paymos.io/docs/webhooks/verify)
- [Supported Currencies & Networks](https://paymos.io/docs/supported-currencies)
- [Pricing](https://paymos.io/pricing)

## Changelog

- 2026-12-19: Initial release.
