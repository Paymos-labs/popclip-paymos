// PopClip CLI test harness entrypoint (excluded from published .popclipextz by leading `_`).
// Run on macOS with:
//   cd source/PaymosCheckout.popclipext
//   /Applications/PopClip.app/Contents/MacOS/PopClip run _test.ts test

import {
  extractCheckoutTarget,
  inspectPaymosSelection,
  isSafeCheckoutUrl,
  redactPaymosSecrets,
} from "./paymos-core.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

export function test(): void {
  assert(
    isSafeCheckoutUrl("https://checkout.paymos.io/invoice/inv_74BPZFhr9qy9Uz2fbRkdJX"),
    "accepts canonical checkout URL",
  );
  assert(
    isSafeCheckoutUrl("https://CHECKOUT.PAYMOS.IO/invoice/inv_orders_test_123"),
    "accepts case-insensitive host and non-secret invoice ID",
  );
  assert(
    isSafeCheckoutUrl("https://pay.paymos.io/i/inv_prod_1"),
    "accepts short payment_url",
  );
  assert(
    !isSafeCheckoutUrl("https://checkout.paymos.io:443/invoice/inv_12345"),
    "rejects explicit port",
  );
  assert(
    !isSafeCheckoutUrl("https://user@checkout.paymos.io/invoice/inv_12345"),
    "rejects userinfo credentials",
  );
  assert(
    !isSafeCheckoutUrl("https://checkout.paymos.io/invoice/inv_12345?next=evil"),
    "rejects query string",
  );
  assert(
    extractCheckoutTarget("https://checkout.paymos.io/invoice/inv_12345..") === null,
    "rejects double-dot suffix",
  );
  assert(
    extractCheckoutTarget(
      "https://evil.example/inv_99999 https://checkout.paymos.io/invoice/inv_valid123",
    ) === null,
    "rejects mixed malicious and valid URLs",
  );

  const bare = extractCheckoutTarget("Invoice inv_74BPZFhr9qy9Uz2fbRkdJX ready");
  assert(
    bare?.checkoutUrl === "https://checkout.paymos.io/invoice/inv_74BPZFhr9qy9Uz2fbRkdJX",
    "normalizes bare invoice ID",
  );

  const inspected = inspectPaymosSelection("0.025000 XAUT on NEAR");
  assert(
    inspected !== null &&
      inspected.summary.includes("gold-backed, 6dp") &&
      inspected.summary.includes("NEAR (deposit-only)"),
    "inspects XAUT and deposit-only NEAR",
  );

  const redacted = redactPaymosSecrets(
    "Authorization: HMAC-SHA256 pk_test_[REDACTED]:AS+pbf8Gl\\/Gee9Oh5XhpasBpXB488AGEoqjDMx+dwak=\nX-Webhook-Signature: t=1700000000,v1=a4fa[REDACTED]ce4c status=401\norders_test_123 users_live_456 Park_test_789 pk_test_****.",
  );
  assert(
    redacted.text ===
      "Authorization: HMAC-SHA256 [REDACTED]\nX-Webhook-Signature: t=1700000000,v1=[REDACTED] status=401\norders_test_123 users_live_456 Park_test_789 pk_test_****.",
    "redacts partial HMAC and webhook signature while preserving trailing context and benign identifiers",
  );

  print("PaymosCheckout PopClip harness checks passed");
}
