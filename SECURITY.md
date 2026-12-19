# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in `popclip-paymos`, please report it privately to **security@paymos.io** rather than opening a public GitHub issue.

Please include:

- A description of the issue and affected file(s)
- Minimal reproduction input (selected text, URL, or header sample)
- PopClip version and macOS version (if applicable)

We will acknowledge your report promptly and coordinate a fix and disclosure timeline.

## Security Architecture

1. **Zero Network Entitlements & Zero Shell Execution:**
   - `source/PaymosCheckout.popclipext/Config.ts` declares **no** `network`, `script`, or `dynamic` entitlements and uses **no** shell scripts.
   - All selected text stays strictly inside PopClip's local JavaScriptCore sandbox. Nothing is ever sent to Paymos or any third-party endpoint.

2. **Strict Checkout URL Validation:**
   - Only `https://checkout.paymos.io/invoice/<id>` and `https://pay.paymos.io/i/<id>` (or bare `inv_<id>` IDs normalized to `https://checkout.paymos.io/invoice/<id>`) are accepted.
   - URLs containing `http://`, userinfo (`@`), explicit ports (including `:443`), query strings (`?`), fragments (`#`), percent-encoding (`%`), backslashes (`\`), path traversal (`..`), extra path segments, control characters, or embedded Paymos key prefixes (`sk_live_`, `sk_test_`, `pk_live_`, `pk_test_`, `rk_live_`, `rk_test_`, `rs_live_`, `rs_test_`, `whsec_`) fail closed and are never opened.
   - If a selection contains a malformed URL referencing Paymos or an invoice ID, the extension fails closed instead of falling back to substring extraction.

3. **Local Secret Redaction:**
   - `Redact Paymos Secrets` sanitizes Paymos API keys, secrets, webhook signing secrets (`whsec_*`), `Authorization: HMAC-SHA256 ...` headers (including partially redacted forms), and `X-Webhook-Signature` headers locally before text is shared in chats or issue trackers.
   - `Inspect Paymos` runs redaction before generating HUD summaries so sensitive tokens are never echoed.

4. **Server-Side Verification Guidance:**
   - Merchants integrating the Paymos API (`https://api.paymos.io`) must sign requests with `X-Request-Timestamp` and `Authorization: HMAC-SHA256 {api_key}:{signature}` and verify webhooks using `X-Webhook-Signature` ([Webhook Verification Docs](https://paymos.io/docs/webhooks/verify)).
