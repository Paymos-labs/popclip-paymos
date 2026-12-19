import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadConformanceModule, loadPopClipExtension } from "./popclip-runtime-harness.mjs";
import { validatePopClipDirectory } from "./validate-directory.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const EXTENSION_DIR = path.join(REPO_ROOT, "source", "PaymosCheckout.popclipext");
const CONTRACT_PATH = path.join(__dirname, "fixtures", "contract.json");
const CONFORMANCE_PATH = path.join(REPO_ROOT, "lib", "paymos-conformance.ts");

const contract = JSON.parse(fs.readFileSync(CONTRACT_PATH, "utf8"));
const conformance = loadConformanceModule(CONFORMANCE_PATH);

function getNestedValue(obj, pathSegments) {
  let cursor = obj;
  for (const segment of pathSegments) {
    assert.ok(cursor !== null && typeof cursor === "object", `Missing object at path segment "${segment}"`);
    cursor = cursor[segment];
  }
  return cursor;
}

test("PopClip Directory metadata, limits, hygiene, zero-entitlement constraints, and LOW-1 README canon pass", () => {
  const result = validatePopClipDirectory(REPO_ROOT);
  assert.deepEqual(result.errors, [], `Directory validation errors: ${result.errors.join("; ")}`);
  assert.equal(result.ok, true);
  assert.equal(result.packages.length, 1);

  const pkg = result.packages[0];
  assert.equal(pkg.name, "PaymosCheckout.popclipext");
  assert.equal(pkg.header.name, "Paymos Checkout");
  assert.equal(pkg.header.identifier, "io.paymos.popclip.extension.checkout");
  assert.equal(pkg.header.popclipVersion, 6221);
  assert.equal(pkg.header.app.name, "Paymos");
  assert.equal(pkg.header.app.link, "https://paymos.io/");
  assert.equal(pkg.header.entitlements, undefined);

  // LOW-1 canonical phrasing check
  const rootReadme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
  assert.ok(
    rootReadme.includes("0% Paymos withdrawal commission (disclosed subsidised network fee only)"),
    "README.md must use canonical withdrawal commission phrasing",
  );
  assert.ok(
    rootReadme.includes("unified double-entry merchant balances per asset"),
    "README.md must use canonical ledger phrasing",
  );
});

test("PopClip sandbox runtime loads Config.ts with zero network globals and runs _test.ts", () => {
  const runtime = loadPopClipExtension(EXTENSION_DIR, "Config.ts");
  assert.equal(runtime.sandboxGlobals.fetch, undefined);
  assert.equal(runtime.sandboxGlobals.XMLHttpRequest, undefined);
  assert.equal(Array.isArray(runtime.extension.actions), true);
  assert.equal(runtime.extension.actions.length, 3);

  const harness = loadPopClipExtension(EXTENSION_DIR, "_test.ts");
  assert.equal(typeof harness.extension.test, "function");
  harness.extension.test();
  assert.ok(harness.calls.prints.some((line) => line.includes("passed")));
});

test("Open Paymos Checkout validates safe checkout URLs, case-insensitive hosts (MEDIUM-2), short URLs, and bare invoice IDs", async () => {
  const runtime = loadPopClipExtension(EXTENSION_DIR, "Config.ts");
  const openAction = runtime.extension.actions.find((a) => a.identifier === "open-checkout");

  // 1. Canonical hosted checkout URL
  const canonicalUrl = "https://checkout.paymos.io/invoice/inv_74BPZFhr9qy9Uz2fbRkdJX";
  assert.equal(runtime.actionMatches(openAction, canonicalUrl), true);
  const res1 = await runtime.invokeAction("open-checkout", canonicalUrl);
  assert.equal(res1.showFailure, 0);
  assert.equal(res1.openUrl.length, 1);
  assert.equal(res1.openUrl[0].url, canonicalUrl);
  assert.equal(res1.openUrl[0].options.activate, true);
  assert.equal(res1.openUrl[0].options.backgroundTab, false);

  // 2. Case-insensitive host (MEDIUM-2) matches trigger regex AND normalizes to lowercase canonical URL
  const upperHostUrl = "https://CHECKOUT.PAYMOS.IO/invoice/inv_74BPZFhr9qy9Uz2fbRkdJX";
  assert.equal(runtime.actionMatches(openAction, upperHostUrl), true);
  const resUpper = await runtime.invokeAction("open-checkout", upperHostUrl);
  assert.equal(resUpper.openUrl[0].url, canonicalUrl);

  const upperShortUrl = "https://PAY.PAYMOS.IO/i/inv_prod_1";
  assert.equal(runtime.actionMatches(openAction, upperShortUrl), true);
  const resUpperShort = await runtime.invokeAction("open-checkout", upperShortUrl);
  assert.equal(resUpperShort.openUrl[0].url, "https://checkout.paymos.io/invoice/inv_prod_1");

  // 3. Single trailing sentence period is allowed (while trailing `..` is rejected in HIGH-3)
  const sentenceUrl = "Visit https://checkout.paymos.io/invoice/inv_74BPZFhr9qy9Uz2fbRkdJX.";
  assert.equal(runtime.actionMatches(openAction, sentenceUrl), true);
  const resSentence = await runtime.invokeAction("open-checkout", sentenceUrl);
  assert.equal(resSentence.openUrl[0].url, canonicalUrl);

  // 4. Short pay.paymos.io/i/{id} URL normalizes to canonical checkout.paymos.io/invoice/{id}
  const shortUrl = "https://pay.paymos.io/i/inv_prod_1";
  assert.equal(runtime.actionMatches(openAction, shortUrl), true);
  const res2 = await runtime.invokeAction("open-checkout", shortUrl);
  assert.equal(res2.openUrl.length, 1);
  assert.equal(res2.openUrl[0].url, "https://checkout.paymos.io/invoice/inv_prod_1");

  // 5. Bare invoice ID inside surrounding prose
  const bareSelection = "Please pay invoice inv_74BPZFhr9qy9Uz2fbRkdJX today.";
  assert.equal(runtime.actionMatches(openAction, bareSelection), true);
  const res3 = await runtime.invokeAction("open-checkout", bareSelection);
  assert.equal(res3.openUrl.length, 1);
  assert.equal(res3.openUrl[0].url, canonicalUrl);

  // 6. Holding Option (⌥) copies normalized URL instead of opening
  const resCopy = await runtime.invokeAction("open-checkout", shortUrl, {
    modifiers: { option: true },
  });
  assert.equal(resCopy.openUrl.length, 0);
  assert.equal(resCopy.copyText.length, 1);
  assert.equal(resCopy.copyText[0].text, "https://checkout.paymos.io/invoice/inv_prod_1");

  // 7. Holding Shift (⇧) opens in background tab
  const resBg = await runtime.invokeAction("open-checkout", canonicalUrl, {
    modifiers: { shift: true },
  });
  assert.equal(resBg.openUrl.length, 1);
  assert.equal(resBg.openUrl[0].options.backgroundTab, true);
  assert.equal(resBg.openUrl[0].options.activate, false);

  // 8. checkoutBehavior = "copy" copies by default and Option opens
  const resOptCopy = await runtime.invokeAction("open-checkout", bareSelection, {
    options: { checkoutBehavior: "copy" },
  });
  assert.equal(resOptCopy.copyText[0].text, canonicalUrl);
  assert.equal(resOptCopy.openUrl.length, 0);

  const resOptToggle = await runtime.invokeAction("open-checkout", bareSelection, {
    options: { checkoutBehavior: "copy" },
    modifiers: { option: true },
  });
  assert.equal(resOptToggle.openUrl[0].url, canonicalUrl);
});

test("HIGH-4: Legitimate invoice IDs with embedded substrings pass across URL, extraction, and inspection while anchored secrets fail closed", async () => {
  const core = loadPopClipExtension(EXTENSION_DIR, "paymos-core.ts").extension;
  const runtime = loadPopClipExtension(EXTENSION_DIR, "Config.ts");

  const validIds = [
    "inv_orders_test_123",
    "inv_users_live_789",
    "inv_Park_test_42",
    "inv_task_live_123",
    "inv_disk_test_456",
  ];

  for (const id of validIds) {
    const url = `https://checkout.paymos.io/invoice/${id}`;
    assert.equal(core.isSafeCheckoutUrl(url), true, `parseSafeCheckoutUrl must allow ${id}`);
    assert.equal(core.extractCheckoutTarget(id)?.checkoutUrl, url, `extractCheckoutTarget must allow bare ${id}`);
    assert.equal(core.extractCheckoutTarget(url)?.checkoutUrl, url, `extractCheckoutTarget must allow URL ${id}`);

    const inspected = core.inspectPaymosSelection(`Invoice ${id} for 47.00 USD`);
    assert.ok(inspected !== null, `inspectPaymosSelection must inspect ${id}`);
    assert.ok(inspected.summary.includes(`Invoice ${id}`), `summary must include ${id}`);
    assert.ok(inspected.summary.includes("47.00 USD (fiat, 2dp)"), `summary must include amount alongside ${id}`);

    const opened = await runtime.invokeAction("open-checkout", id);
    assert.equal(opened.openUrl[0]?.url, url);
  }

  const secretBearingIds = [
    "_sk_live_abc",
    "sk_live_demo1",
    "inv_sk_live_demo",
    "inv_sk_test_123",
    "inv_pk_live_123",
    "inv_rk_test_123",
    "inv_rs_live_123",
    "inv_whsec_abc",
    "inv_wgt_abc",
  ];

  for (const badId of secretBearingIds) {
    assert.equal(
      core.isSafeCheckoutUrl(`https://checkout.paymos.io/invoice/${badId}`),
      false,
      `Must reject URL with secret marker: ${badId}`,
    );
    assert.equal(core.extractCheckoutTarget(badId), null, `Must reject bare ID with secret marker: ${badId}`);
  }
});

test("HIGH-3: Open Paymos Checkout fails closed on controls, non-:// schemes, schemeless URLs, trailing .., and mixed malicious+valid URLs", async () => {
  const runtime = loadPopClipExtension(EXTENSION_DIR, "Config.ts");
  const openAction = runtime.extension.actions.find((a) => a.identifier === "open-checkout");

  const unsafeInputs = [
    "http://checkout.paymos.io/invoice/inv_12345",
    "https://user:pass@checkout.paymos.io/invoice/inv_12345",
    "https://@checkout.paymos.io/invoice/inv_12345",
    "https://checkout.paymos.io:443/invoice/inv_12345",
    "https://checkout.paymos.io:8443/invoice/inv_12345",
    "https://checkout.paymos.io:/invoice/inv_12345",
    "https://checkout.paymos.io/invoice/inv_12345?next=https://evil.example",
    "https://checkout.paymos.io/invoice/inv_12345#frag",
    "https://checkout.paymos.io/invoice/inv_12345%2f..%2fadmin",
    "https://checkout.paymos.io/invoice/inv_12345\\evil",
    "https://checkout.paymos.io/invoice/../inv_12345",
    "https://checkout.paymos.io/invoice/inv_12345/extra",
    "https://checkout.paymos.io/i/inv_12345",
    "https://pay.paymos.io/invoice/inv_12345",
    ["https://paymos.io", "i", "inv_12345"].join("/"),
    "https://other.paymos.io/invoice/inv_12345",
    "https://checkout.paymos.io.evil.example/invoice/inv_12345",
    "https://checkout.paymos.io/invoice/sk_live_demo1",
    "https://checkout.paymos.io/invoice/sk_test_demo1",
    "https://checkout.paymos.io/invoice/whsec_demo1",
    "https://checkout.paymos.io/invoice/wgt_demo1",
    "https://pay.paymos.io/i/inv_sk_live_demo",
    "inv_12345?evil=1",
    "inv_12345/../../etc",
    "inv_sk_test_leak",
    "inv_whsec_leak",
    // HIGH-3 specific vectors:
    "https://checkout.paymos.io/invoice/inv_12345\r\n?evil=1",
    "inv_12345\r\n?evil=1",
    "https://checkout.paymos.io/invoice/inv_12345\u000b?evil=1",
    "inv_12345\u000b?evil=1",
    "https://checkout.paymos.io/invoice/inv_12345\u2028?evil=1",
    "inv_12345\u2028?evil=1",
    "inv_12345\u0000",
    "inv_12345\u0085",
    "javascript:alert('inv_12345')",
    "data:text/html,inv_12345",
    "paymos.io?a=1&id=inv_12345",
    "evil.example/inv_12345",
    "https://checkout.paymos.io/invoice/inv_12345..",
    "inv_12345..",
    "https://evil.example/inv_99999 https://checkout.paymos.io/invoice/inv_valid123",
    "https://checkout.paymos.io/invoice/inv_valid123 https://evil.example/inv_99999",
    // HIGH-R2-6 specific vectors:
    "href=javascript:alert('inv_12345')",
    "x=data:text/html,inv_12345",
    "//evil.example/?id=inv_12345",
    "//evil.example/redirect?next=1 https://checkout.paymos.io/invoice/inv_valid123",
    "http:evil.example/?id=inv_12345",
    "https:evil.example/?id=inv_12345",
    "user@evil.example/?id=inv_12345",
    "127.0.0.1/?id=inv_12345",
    "localhost:8080/?id=inv_12345",
    "foo?x=inv_12345",
    "foo#inv_12345",
    "foo\\bar_inv_12345",
    "user@host_inv_12345",
  ];

  for (const input of unsafeInputs) {
    const res = await runtime.invokeAction("open-checkout", input);
    assert.equal(res.openUrl.length, 0, `Must NOT open unsafe input: ${JSON.stringify(input)}`);
    assert.equal(res.copyText.length, 0, `Must NOT copy unsafe input: ${JSON.stringify(input)}`);
    assert.equal(res.showFailure, 1, `Expected showFailure for unsafe input: ${JSON.stringify(input)}`);
  }

  // Trigger regex stays quiet on tampered/trailing-dot/lookalike URLs
  assert.equal(runtime.actionMatches(openAction, "https://checkout.paymos.io/invoice/inv_12345?evil=1"), false);
  assert.equal(runtime.actionMatches(openAction, "https://checkout.paymos.io/invoice/inv_12345.."), false);
  assert.equal(runtime.actionMatches(openAction, "https://checkout.paymos.io.evil.example/invoice/inv_12345"), false);
  assert.equal(runtime.actionMatches(openAction, "ordinary english sentence without invoice"), false);
});

test("HIGH-1 & HIGH-R2-1/2/3: extractCheckoutTarget and redactPaymosSecrets run in linear O(N) time (< 20ms) without ReDoS", () => {
  const core = loadPopClipExtension(EXTENSION_DIR, "paymos-core.ts").extension;

  const timed = (label, fn) => {
    const start = performance.now();
    const out = fn();
    const elapsedMs = performance.now() - start;
    assert.ok(elapsedMs < 20, `${label} took ${elapsedMs.toFixed(2)}ms (limit < 20ms)`);
    return out;
  };

  assert.equal(timed('extractCheckoutTarget("inv_".repeat(6000))', () => core.extractCheckoutTarget("inv_".repeat(6000))), null);
  assert.equal(timed('HIGH-R2-1 NEWLINE_SMUGGLE_RE', () => core.extractCheckoutTarget(`${"\n".repeat(20000)}x`)), null);
  assert.equal(timed('HIGH-R2-1 newline+spaces', () => core.extractCheckoutTarget(`\n${" ".repeat(20000)}x`)), null);
  assert.equal(timed('HIGH-R2-2 trailing parens', () => core.extractCheckoutTarget(`${")".repeat(20000)}a`)), null);
  assert.equal(timed('HIGH-R2-2 leading parens', () => core.extractCheckoutTarget(`${"(".repeat(20000)}a`)), null);
  assert.equal(timed('SCHEMELESS_URL_TOKEN_RE long dots', () => core.extractCheckoutTarget(`${"aa.".repeat(6000)}aa`)), null);

  const bearerDots = `Bearer ${".".repeat(20000)}a`;
  const redactedDots = timed('HIGH-R2-3 redactPaymosSecrets Bearer dots', () => core.redactPaymosSecrets(bearerDots));
  assert.equal(redactedDots.text, "Bearer [REDACTED]");
  assert.equal(timed('HIGH-R2-3 REDACT_ACTION_REGEX Bearer dots', () => core.REDACT_ACTION_REGEX.test(bearerDots)), true);

  const adversarialHmac = `HMAC-SHA256 ${"a".repeat(20000)}:${"b".repeat(20000)}`;
  const redactedHmac = timed('40KB HMAC redaction', () => core.redactPaymosSecrets(adversarialHmac));
  assert.equal(redactedHmac.text, "HMAC-SHA256 [REDACTED]");

  const adversarialWebhook = `X-Webhook-Signature: t=1700000000${",v1=[REDACTED]".repeat(2000)}`;
  assert.equal(timed('2000 redacted v1 segments', () => core.REDACT_ACTION_REGEX.test(adversarialWebhook)), false);

  const adversarialStandaloneV1 = `t=1700000000${",v1=deadbeef".repeat(2000)}`;
  assert.equal(timed('2000 short standalone v1 segments', () => core.REDACT_ACTION_REGEX.test(adversarialStandaloneV1)), false);
});

test("Inspect Paymos classifies stablecoins, gold-backed XAUT, 45 fiat currencies, 13 networks, and reversed JSON key order (MEDIUM-2)", async () => {
  const runtime = loadPopClipExtension(EXTENSION_DIR, "Config.ts");
  const inspectAction = runtime.extension.actions.find((a) => a.identifier === "inspect-paymos");

  // Stablecoin + TON (deposit & withdrawal)
  const usdtRes = await runtime.invokeAction("inspect-paymos", "10.50 USDT on TON");
  assert.equal(usdtRes.showText.length, 1);
  assert.match(usdtRes.showText[0].text, /10\.50 USDT \(stablecoin, 2dp\)/);
  assert.match(usdtRes.showText[0].text, /TON \(deposit & withdrawal\)/);

  // Gold-backed XAUT (6 decimals) + NEAR (deposit-only)
  const xautRes = await runtime.invokeAction("inspect-paymos", "0.025000 XAUT via NEAR");
  assert.equal(xautRes.showText.length, 1);
  assert.match(xautRes.showText[0].text, /0\.025000 XAUT \(gold-backed, 6dp\)/);
  assert.match(xautRes.showText[0].text, /NEAR \(deposit-only\)/);

  // SUI is deposit-only
  const suiRes = await runtime.invokeAction("inspect-paymos", "25.00 USDC SUI");
  assert.match(suiRes.showText[0].text, /SUI \(deposit-only\)/);

  // Zero-decimal fiat (JPY) valid vs invalid decimal precision
  const jpyOk = await runtime.invokeAction("inspect-paymos", "5000 JPY");
  assert.match(jpyOk.showText[0].text, /5000 JPY \(fiat, 0dp\)/);

  const jpyBad = await runtime.invokeAction("inspect-paymos", "99.99 JPY");
  assert.match(jpyBad.showText[0].text, /invalid \(JPY allows at most 0 decimal places\)/);

  // Three-decimal fiat (KWD / BHD) valid vs invalid
  const kwdOk = await runtime.invokeAction("inspect-paymos", "12.500 KWD");
  assert.match(kwdOk.showText[0].text, /12\.500 KWD \(fiat, 3dp\)/);

  const bhdBad = await runtime.invokeAction("inspect-paymos", "12.5005 BHD");
  assert.match(bhdBad.showText[0].text, /invalid \(BHD allows at most 3 decimal places\)/);

  // Two-decimal fiat + Option (⌥) copies summary instead of HUD display
  const usdCopy = await runtime.invokeAction("inspect-paymos", "47.00 USD", {
    modifiers: { option: true },
  });
  assert.equal(usdCopy.showText.length, 0);
  assert.equal(usdCopy.copyText.length, 1);
  assert.match(usdCopy.copyText[0].text, /47\.00 USD \(fiat, 2dp\)/);

  // JSON invoice payload (standard and reversed key order — MEDIUM-2)
  const jsonRes = await runtime.invokeAction(
    "inspect-paymos",
    '{"invoice_id":"inv_prod_1","amount":"47.00","currency":"USD"}',
  );
  assert.match(jsonRes.showText[0].text, /Invoice inv_prod_1/);
  assert.match(jsonRes.showText[0].text, /47\.00 USD \(fiat, 2dp\)/);

  const reversedJson = '{"currency":"USD","amount":"47.00"}';
  assert.equal(runtime.actionMatches(inspectAction, reversedJson), true);
  const reversedRes = await runtime.invokeAction("inspect-paymos", reversedJson);
  assert.match(reversedRes.showText[0].text, /47\.00 USD \(fiat, 2dp\)/);

  // Case-insensitive host matches Inspect trigger regex (MEDIUM-2)
  assert.equal(
    runtime.actionMatches(inspectAction, "https://CHECKOUT.PAYMOS.IO/invoice/inv_prod_1"),
    true,
  );

  // Never echoes secrets in HUD output
  const secretSelection = "Invoice inv_prod_1 with sk_test_secret and 10.00 USD";
  const safeHud = await runtime.invokeAction("inspect-paymos", secretSelection);
  assert.equal(safeHud.showText.length, 1);
  assert.equal(safeHud.showText[0].text.includes("sk_test_secret"), false);

  // MEDIUM-R2-3: secret glued to inv_ must NOT fabricate a truncated invoice ID
  const core = loadPopClipExtension(EXTENSION_DIR, "paymos-core.ts").extension;
  assert.equal(core.inspectPaymosSelection("inv_12345_sk_test_abc"), null);
  assert.equal(core.extractCheckoutTarget("inv_12345_[REDACTED_PAYMOS_SECRET]"), null);
  assert.equal(core.extractCheckoutTarget("[REDACTED_PAYMOS_SECRET]-inv_12345"), null);
  assert.equal(core.extractCheckoutTarget("[REDACTED_PAYMOS_SECRET]inv_12345"), null);
  const gluedHud = await runtime.invokeAction("inspect-paymos", "inv_12345_sk_test_abc");
  assert.equal(gluedHud.showText.length, 0);
  assert.equal(gluedHud.showFailure, 1);

  // Option gating disables action when showInspect is false
  assert.equal(runtime.actionMatches(inspectAction, "47.00 USD", { showInspect: true }), true);
  assert.equal(runtime.actionMatches(inspectAction, "47.00 USD", { showInspect: false }), false);
  assert.equal(runtime.actionMatches(inspectAction, "PHP 8.3 release notes"), false);
});

test("HIGH-2 & MEDIUM-1: Redact Paymos Secrets handles partial [REDACTED], JSON-escaped/percent-encoded HMAC, Bearer/Basic/Token, case-insensitivity, _-prefixed keys, multi-v1, and preserves log context & prose", async () => {
  const runtime = loadPopClipExtension(EXTENSION_DIR, "Config.ts");
  const redactAction = runtime.extension.actions.find((a) => a.identifier === "redact-secrets");

  const syntheticLiveSecret = ["sk", "live", "a".repeat(24)].join("_");
  const authBearerLine = ["Authorization", "Bearer eyJhbGciOiJIUzI1NiJ9.abc.def"].join(": ");
  const authBasicLine = ["Authorization", "Basic dXNlcjpwYXNz"].join(": ");
  const authTokenLine = ["Authorization", "Token tok_abc123def"].join(": ");
  const escapedJsonBearer = `\\"${"Authorization"}\\": \\"${"Bearer"} tok_escaped_99\\"`;

  const sampleLog = [
    `PAYMOS_API_KEY=pk_test_demo123`,
    `PAYMOS_API_SECRET=sk_test_demo456`,
    `UPPER_SECRET=SK_TEST_UPPER99`,
    `LIVE_SECRET=${syntheticLiveSecret}`,
    `EMBEDDED_SECRET=inv_sk_test_secret123`,
    `LIVE_PUB=PK_LIVE_DEMO789`,
    `WIDGET_KEY=wgt_demo_key_1`,
    `WIDGET_UPPER=WGT_DEMO_KEY_2`,
    `PAYOUT_KEY=rk_live_demo111`,
    `PAYOUT_TEST=rk_test_demo222`,
    `PAYOUT_SEC=rs_live_demo333`,
    `PAYOUT_SEC_TEST=rs_test_demo444`,
    `WEBHOOK_SECRET=WHSEC_DEMO555`,
    `Authorization: HMAC-SHA256 pk_test_key:AS+pbf8GlSGee9Oh5XhpasBpXB488AGEoqjDMx+dwak=`,
    `authorization: hmac-sha256 pk_test_[REDACTED]:AS+pbf8GlSGee9Oh5XhpasBpXB488AGEoqjDMx+dwak=`,
    `Authorization: HMAC-SHA256 [REDACTED]key:AS+pbf8GlSGee9Oh5XhpasBpXB488AGEoqjDMx+dwak=`,
    `Authorization: HMAC-SHA256 pk_test_key:AS+[REDACTED]wak=`,
    `Authorization: HMAC-SHA256 pk_test_key:AS+pbf8Gl\\/Gee9Oh5XhpasBpXB488AGEoqjDMx+dwak=`,
    `Authorization: HMAC-SHA256 pk_test_key:AS%2Bpbf8Gl%2FGee9Oh5XhpasBpXB488AGEoqjDMx%2Bdwak%3D`,
    authBearerLine,
    authBasicLine,
    authTokenLine,
    escapedJsonBearer,
    `Standalone Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig.`,
    `Standalone Bearer tok_bang_123!`,
    `Standalone Bearer tok_q_123?`,
    `Standalone Bearer tok_col_123:`,
    `X-Webhook-Signature: t=1700000000,v1=deadbeef,v1=a4fa[REDACTED]ce4c,v1=8f62822925c2d12af1b822edcc1e9392ce064c20d003cbbc11f131485348005b status=401 order=inv_123`,
    `{"x-webhook-signature": "t=1700000000,v1=8f62822925c2d12af1b822edcc1e9392ce064c20d003cbbc11f131485348005b"}`,
    `The header X-Webhook-Signature: see docs`,
    `Paymos does not use Bearer authentication.`,
    `Keep identifiers: orders_test_123 users_live_456 Park_test_789 task_live_1 disk_test_2 pk_test_****.`,
  ].join("\n");

  assert.equal(runtime.actionMatches(redactAction, sampleLog), true);

  const pasted = await runtime.invokeAction("redact-secrets", sampleLog, {
    context: { canPaste: true },
  });
  assert.equal(pasted.pasteText.length, 1);
  assert.equal(pasted.pasteText[0].options.restore, true);
  assert.equal(pasted.copyText.length, 0);

  const out = pasted.pasteText[0].text;
  const leakedTokens = [
    "pk_test_demo123",
    "sk_test_demo456",
    "SK_TEST_UPPER99",
    syntheticLiveSecret,
    "sk_test_secret123",
    "PK_LIVE_DEMO789",
    "wgt_demo_key_1",
    "WGT_DEMO_KEY_2",
    "rk_live_demo111",
    "rk_test_demo222",
    "rs_live_demo333",
    "rs_test_demo444",
    "WHSEC_DEMO555",
    "AS+pbf8Gl",
    "AS%2Bpbf8Gl",
    "AS+[REDACTED]wak=",
    "eyJhbGciOiJIUzI1NiJ9",
    "dXNlcjpwYXNz",
    "tok_abc123def",
    "tok_escaped_99",
    "tok_bang_123",
    "tok_q_123",
    "tok_col_123",
    "deadbeef",
    "a4fa[REDACTED]ce4c",
    "8f62822925c2d12af1b822edcc1e9392ce064c20d003cbbc11f131485348005b",
  ];
  for (const leaked of leakedTokens) {
    assert.equal(out.includes(leaked), false, `Must NOT leak token in redacted output: ${leaked}`);
  }

  assert.match(out, /EMBEDDED_SECRET=inv_\[REDACTED_PAYMOS_SECRET\]/);
  assert.match(out, /WIDGET_KEY=\[REDACTED_PAYMOS_WIDGET_KEY\]/);
  assert.match(out, /WIDGET_UPPER=\[REDACTED_PAYMOS_WIDGET_KEY\]/);
  assert.match(out, /Standalone Bearer \[REDACTED\]\./);
  assert.match(out, /Standalone Bearer \[REDACTED\]!/);
  assert.match(out, /Standalone Bearer \[REDACTED\]\?/);
  assert.match(out, /Standalone Bearer \[REDACTED\]:/);
  assert.ok(out.includes(`\\"${"Authorization"}\\": \\"${"Bearer"} [REDACTED]\\"`));

  // MEDIUM-1: Trailing log context and prose preserved cleanly
  assert.ok(
    out.includes(
      "X-Webhook-Signature: t=1700000000,v1=[REDACTED],v1=[REDACTED],v1=[REDACTED] status=401 order=inv_123",
    ),
  );
  assert.ok(out.includes('{"x-webhook-signature": "t=1700000000,v1=[REDACTED]"}'));
  assert.ok(out.includes("The header X-Webhook-Signature: see docs"));
  assert.ok(out.includes("Paymos does not use Bearer authentication."));
  assert.ok(
    out.includes("Keep identifiers: orders_test_123 users_live_456 Park_test_789 task_live_1 disk_test_2 pk_test_****."),
  );

  // Idempotent on already-redacted output
  assert.equal(runtime.actionMatches(redactAction, out), false);
  const secondPass = await runtime.invokeAction("redact-secrets", out);
  assert.equal(secondPass.showFailure, 1);

  // False positives never trigger Redact action
  const benignInputs = [
    "orders_test_123",
    "users_live_456",
    "Park_test_789",
    "task_live_1",
    "disk_test_2",
    "pk_test_****.",
    "Paymos uses HMAC-SHA256 request signing.",
    "Paymos does not use Bearer authentication.",
    "The header X-Webhook-Signature: see docs",
  ];
  for (const benign of benignInputs) {
    assert.equal(runtime.actionMatches(redactAction, benign), false, `False positive on: ${benign}`);
  }

  // Read-only context or Option modifier copies instead of pasting
  const readOnly = await runtime.invokeAction("redact-secrets", "token=whsec_demo1", {
    context: { canPaste: false },
  });
  assert.equal(readOnly.pasteText.length, 0);
  assert.equal(readOnly.copyText[0].text, "token=[REDACTED_PAYMOS_WEBHOOK_SECRET]");

  const optCopy = await runtime.invokeAction("redact-secrets", "token=whsec_demo1", {
    context: { canPaste: true },
    modifiers: { option: true },
  });
  assert.equal(optCopy.pasteText.length, 0);
  assert.equal(optCopy.copyText[0].text, "token=[REDACTED_PAYMOS_WEBHOOK_SECRET]");
});

test("HIGH-R2-4/5 & MEDIUM-R2-1/2: Case-insensitive V1/[redacted], standalone multi-v1 & 68-hex, masked HMAC keys, dot-prefixed Bearer, and trailing punctuation idempotency", () => {
  const core = loadPopClipExtension(EXTENSION_DIR, "paymos-core.ts").extension;

  // HIGH-R2-4: uppercase V1= and lowercase [redacted] inside X-Webhook-Signature
  const upperV1 = "X-Webhook-Signature: t=1700000000,V1=deadbeef,v1=a4fa[redacted]ce4c";
  assert.equal(core.REDACT_ACTION_REGEX.test(upperV1), true);
  const redUpperV1 = core.redactPaymosSecrets(upperV1);
  assert.equal(redUpperV1.text, "X-Webhook-Signature: t=1700000000,V1=[REDACTED],v1=[REDACTED]");
  assert.equal(core.REDACT_ACTION_REGEX.test(redUpperV1.text), false);
  assert.equal(core.redactPaymosSecrets("X-Webhook-Signature: t=1700000000,v1=[redacted]").changed, false);
  assert.equal(core.REDACT_ACTION_REGEX.test("X-Webhook-Signature: t=1700000000,v1=[redacted]"), false);

  // HIGH-R2-5: standalone multi-v1 with leading short hex triggers & redacts; 68-hex does NOT false-trigger
  const validHex64 = "8f62822925c2d12af1b822edcc1e9392ce064c20d003cbbc11f131485348005b";
  const multiStandalone = `t=1700000000,v1=deadbeef,v1=${validHex64}`;
  assert.equal(core.REDACT_ACTION_REGEX.test(multiStandalone), true);
  const redMultiStandalone = core.redactPaymosSecrets(multiStandalone);
  assert.equal(redMultiStandalone.text, "t=1700000000,v1=[REDACTED],v1=[REDACTED]");
  assert.equal(core.REDACT_ACTION_REGEX.test(redMultiStandalone.text), false);

  const hex68 = `t=1700000000,v1=${"a".repeat(68)}`;
  assert.equal(core.REDACT_ACTION_REGEX.test(hex68), false);
  assert.equal(core.redactPaymosSecrets(hex68).changed, false);

  // MEDIUM-R2-1: masked key (`pk_test_****`) paired with live HMAC signature
  const maskedHmac = "Authorization: HMAC-SHA256 pk_test_****:AS+pbf8GlSGee9Oh5XhpasBpXB488AGEoqjDMx+dwak=";
  assert.equal(core.REDACT_ACTION_REGEX.test(maskedHmac), true);
  assert.equal(core.redactPaymosSecrets(maskedHmac).text, "Authorization: HMAC-SHA256 [REDACTED]");

  // MEDIUM-R2-2: trailing punctuation around [REDACTED] webhook & Bearer/Basic/Token stays idempotent
  const authRedactedComma = `${["Authorization", "Bearer [REDACTED]"].join(": ")},`;
  const authRedactedParen = `(${["Authorization", "Bearer [REDACTED]"].join(": ")})`;
  const authRedactedBrace = `{${["Authorization", "Bearer [REDACTED]"].join(": ")}}`;
  const authRedactedSemi = `${["Authorization", "Bearer [REDACTED]"].join(": ")};`;
  const webhookRedactedDot = "X-Webhook-Signature: t=1700000000,v1=[REDACTED].";
  const webhookRedactedParen = "(X-Webhook-Signature: t=1700000000,v1=[REDACTED])";

  for (const idempotent of [
    authRedactedComma,
    authRedactedParen,
    authRedactedBrace,
    authRedactedSemi,
    webhookRedactedDot,
    webhookRedactedParen,
    "Bearer [REDACTED],",
    "(Bearer [REDACTED])",
  ]) {
    assert.equal(core.REDACT_ACTION_REGEX.test(idempotent), false, `Must not false-trigger: ${idempotent}`);
    assert.equal(core.redactPaymosSecrets(idempotent).changed, false, `Must stay idempotent: ${idempotent}`);
  }

  // Preserves `,`, `)`, `;`, `}` when redacting live credentials
  const authLiveComma = `${["Authorization", "Bearer tok_live_1"].join(": ")},`;
  assert.equal(core.redactPaymosSecrets(authLiveComma).text, authRedactedComma);
  const authLiveParen = `(${["Authorization", "Bearer tok_live_1"].join(": ")})`;
  assert.equal(core.redactPaymosSecrets(authLiveParen).text, authRedactedParen);
  const authLiveBrace = `{${["Authorization", "Basic dXNlcjpwYXNz"].join(": ")}}`;
  assert.equal(core.redactPaymosSecrets(authLiveBrace).text, `{${["Authorization", "Basic [REDACTED]"].join(": ")}}`);
  const authLiveSemi = `${["Authorization", "Token tok_123"].join(": ")};`;
  assert.equal(core.redactPaymosSecrets(authLiveSemi).text, `${["Authorization", "Token [REDACTED]"].join(": ")};`);

  // Dot-prefixed Bearer tokens trigger AND redact consistently
  const authDotBearer = ["Authorization", "Bearer .secret123"].join(": ");
  assert.equal(core.REDACT_ACTION_REGEX.test(authDotBearer), true);
  assert.equal(core.redactPaymosSecrets(authDotBearer).text, ["Authorization", "Bearer [REDACTED]"].join(": "));

  const standaloneDotBearer = "Bearer .secret123";
  assert.equal(core.REDACT_ACTION_REGEX.test(standaloneDotBearer), true);
  assert.equal(core.redactPaymosSecrets(standaloneDotBearer).text, "Bearer [REDACTED]");
});

test("CRITICAL-1 & MEDIUM-3: signRequest, buildCanonicalString, and buildCanonicalQuery enforce strict fail-closed validation", () => {
  const validBase = {
    apiKey: "pk_test_key",
    apiSecret: "my_custom_signing_secret",
    timestamp: "1700000000",
    method: "GET",
    path: "/v1/invoices",
    query: "?limit=50",
    body: "",
  };

  // Sanity: valid request passes
  assert.ok(conformance.signRequest(validBase).signature.length > 0);

  // Invalid timestamps (0, negative, leading zeros, > 999_999_999_999, float, non-digit)
  for (const badTs of [0, -1, 1.5, 1_000_000_000_000, "0", "01700000000", "-1700000000", "1700000000 ", ""]) {
    assert.throws(() => conformance.signRequest({ ...validBase, timestamp: badTs }), TypeError, `Reject ts=${String(badTs)}`);
  }

  // Invalid methods (lowercase, whitespace, newline, empty, digits)
  for (const badMethod of ["get", "post", "GET ", "GET\r\n", "", "G3T", "GET/1"]) {
    assert.throws(() => conformance.signRequest({ ...validBase, method: badMethod }), TypeError, `Reject method=${JSON.stringify(badMethod)}`);
  }

  // Invalid apiKey / apiSecret (empty, controls, unpaired surrogates, space/colon in apiKey)
  for (const badKey of ["", "   ", "pk_test_key\n", "pk_test_key:extra", "pk_test_key extra", "pk_test_\uD800"]) {
    assert.throws(() => conformance.signRequest({ ...validBase, apiKey: badKey }), TypeError, `Reject apiKey=${JSON.stringify(badKey)}`);
  }
  for (const badSecret of ["", "   ", "secret\x00val", "secret\nval", "secret\uD800"]) {
    assert.throws(() => conformance.signRequest({ ...validBase, apiSecret: badSecret }), TypeError, `Reject apiSecret=${JSON.stringify(badSecret)}`);
  }

  // Invalid paths
  const badPaths = [
    "v1/invoices",
    "/v1/invoices#frag",
    "/v1/invoices\\admin",
    "/v1/../admin",
    "/v1/%2e%2e/admin",
    "/v1/.",
    "/v1/%2F.",
    "/v1/a%2F.%2Fb",
    "/v1/invoices?limit=1",
    "/v1/invoices/\x00",
    "/v1/invoices/%00",
    "/v1/invoices/%C2%85",
    "/v1/invoices/%E2%80%A8",
    "/v1/invoices/a%FFb",
    "/v1/invoices/a%FF%20sk_test_abc",
    "/v1/invoices/100%25%20%2500",
    "/v1/invoices/100%ZZ%00",
    "/v1/invoices/{id}",
    "/v1/invoices/[id]",
    "/v1/invoices/a|b",
    "/v1/invoices/a^b",
    "/v1/invoices/<a>",
    '/v1/invoices/"a"',
    "/v1/invoices/`a`",
    "/v1/invoices/'a'",
    "/v1/invoices/%25252525252541", // 7 decode passes (> 6)
    "/v1/invoices/sk_test_leak",
    "/v1/invoices/whsec_leak",
    "/v1/invoices/my_custom_signing_secret", // active apiSecret
    "/v1/invoices/%6dy_custom_signing_secret", // percent-encoded active apiSecret
  ];
  for (const badPath of badPaths) {
    assert.throws(() => conformance.signRequest({ ...validBase, path: badPath }), TypeError, `Reject path=${JSON.stringify(badPath)}`);
  }

  // Invalid queries
  const badQueries = [
    "limit=50",
    "?",
    "?limit=50?extra=1",
    "?&limit=50",
    "?limit=50&",
    "?limit=50&&status=paid",
    "?=50",
    "?limit=50#frag",
    "?limit=50\\x",
    "?limit=50\n",
    "?limit=%0A",
    "?limit=%7F",
    "?limit=%E2%80%A9",
    "?limit=%FF",
    "?limit=100%25%20%2500",
    "?limit=100%ZZ%00",
    "?limit=%25252525252541", // > 6 passes
    "?limit={50}",
    "?k=sk_test_leak",
    "?k=%73k_test_leak",
    "?k=whsec_leak",
    "?k=my_custom_signing_secret",
    "?k=%6dy_custom_signing_secret",
  ];
  for (const badQuery of badQueries) {
    assert.throws(() => conformance.signRequest({ ...validBase, query: badQuery }), TypeError, `Reject query=${JSON.stringify(badQuery)}`);
  }

  // Valid edge queries pass (<= 6 passes, valid literal `%25`, valid RFC 3986 `%2F`)
  assert.ok(conformance.signRequest({ ...validBase, query: "?note=100%25" }).signature.length > 0);
  assert.ok(conformance.signRequest({ ...validBase, query: "?note=%252525252541" }).signature.length > 0);

  // MEDIUM-3: buildCanonicalQuery strictness
  assert.throws(() => conformance.buildCanonicalQuery({ "": "1" }), TypeError);
  assert.throws(() => conformance.buildCanonicalQuery({ limit: Number.NaN }), TypeError);
  assert.throws(() => conformance.buildCanonicalQuery({ limit: Number.POSITIVE_INFINITY }), TypeError);
  assert.throws(() => conformance.buildCanonicalQuery({ limit: Number.NEGATIVE_INFINITY }), TypeError);
  assert.throws(() => conformance.buildCanonicalQuery({ status: [] }), TypeError);
  assert.throws(() => conformance.buildCanonicalQuery({ "bad\nkey": "1" }), TypeError);
  assert.throws(() => conformance.buildCanonicalQuery({ key: "bad\x00val" }), TypeError);
  assert.throws(() => conformance.buildCanonicalQuery({ key: "bad\uD800val" }), TypeError);
});

test("HIGH-5 & HIGH-6: verifyWebhookSignature supports previousSecret rotation in constant time and enforces strict bounds", () => {
  const vec = contract.vectors.webhook;
  const oldSecret = "whsec_previous_secret";
  const newSecret = "whsec_current_secret";
  const body = vec.raw_body;
  const ts = vec.timestamp;

  const sigWithOld = conformance.signWebhookPayload(oldSecret, ts, body);
  const sigWithNew = conformance.signWebhookPayload(newSecret, ts, body);

  // Rotation: verifies against previousSecret
  const prevOk = conformance.verifyWebhookSignature({
    secret: newSecret,
    previousSecret: oldSecret,
    header: `t=${ts},v1=${"0".repeat(64)},v1=${sigWithOld}`,
    rawBody: body,
    nowSeconds: ts,
    toleranceSeconds: 300,
  });
  assert.equal(prevOk.valid, true);
  assert.equal(prevOk.matchedSecret, "previous");
  assert.equal(prevOk.matchedIndex, 1);

  // Rotation: verifies against primary secret
  const primOk = conformance.verifyWebhookSignature({
    secret: newSecret,
    previousSecret: oldSecret,
    header: `t=${ts},v1=${sigWithNew}`,
    rawBody: body,
    nowSeconds: ts,
    toleranceSeconds: 300,
  });
  assert.equal(primOk.valid, true);
  assert.equal(primOk.matchedSecret, "primary");

  // Rotation: fails when neither secret matches
  const neitherFail = conformance.verifyWebhookSignature({
    secret: newSecret,
    previousSecret: oldSecret,
    header: `t=${ts},v1=${"a".repeat(64)}`,
    rawBody: body,
    nowSeconds: ts,
    toleranceSeconds: 300,
  });
  assert.equal(neitherFail.valid, false);
  assert.equal(neitherFail.reason, "signature_mismatch");

  // HIGH-6 strict bounds
  assert.equal(
    conformance.verifyWebhookSignature({ secret: vec.secret, header: vec.header, rawBody: body, nowSeconds: 0 }).reason,
    "invalid_now",
  );
  assert.equal(
    conformance.verifyWebhookSignature({ secret: vec.secret, header: vec.header, rawBody: body, nowSeconds: -5 }).reason,
    "invalid_now",
  );
  assert.equal(
    conformance.verifyWebhookSignature({ secret: vec.secret, header: vec.header, rawBody: body, nowSeconds: ts, toleranceSeconds: 0 }).reason,
    "invalid_tolerance",
  );
  assert.equal(
    conformance.verifyWebhookSignature({ secret: vec.secret, header: vec.header, rawBody: body, nowSeconds: ts, toleranceSeconds: 86_401 }).reason,
    "invalid_tolerance",
  );
  assert.equal(
    conformance.verifyWebhookSignature({ secret: "whsec_\nbad", header: vec.header, rawBody: body, nowSeconds: ts }).reason,
    "invalid_secret",
  );
  assert.equal(
    conformance.verifyWebhookSignature({ secret: vec.secret, previousSecret: "", header: vec.header, rawBody: body, nowSeconds: ts }).reason,
    "invalid_secret",
  );

  // Header syntax bounds: leading zero, t=0, duplicate t=, uppercase hex, empty v1=, garbage, >16 v1=, >4096 bytes
  const malformedHeaders = [
    `t=0,v1=${vec.signature}`,
    `t=0${ts},v1=${vec.signature}`,
    `t=${ts},t=${ts},v1=${vec.signature}`,
    `t=${ts},v1=${vec.signature.toUpperCase()}`,
    `t=${ts},v1=`,
    `t=${ts},v1=${vec.signature},garbage`,
    `t=${ts},v1=${vec.signature},extra=1`,
    `t=${ts},${Array.from({ length: 17 }, () => `v1=${vec.signature}`).join(",")}`,
    `t=${ts},v1=${vec.signature}\n`,
    `t=${ts},v1=${vec.signature}\uD800`,
    `t=${ts},${" ".repeat(4100)}v1=${vec.signature}`,
  ];
  for (const badHeader of malformedHeaders) {
    const res = conformance.verifyWebhookSignature({
      secret: vec.secret,
      header: badHeader,
      rawBody: body,
      nowSeconds: ts,
      toleranceSeconds: 300,
    });
    assert.equal(res.valid, false, `Must reject malformed header: ${badHeader.slice(0, 60)}`);
    assert.equal(res.reason, "malformed_header", `Expected malformed_header for: ${badHeader.slice(0, 60)}`);
  }

  // Exactly 16 v1= signatures is accepted
  const header16 = `t=${ts},${Array.from({ length: 15 }, () => `v1=${"0".repeat(64)}`).join(",")},v1=${vec.signature}`;
  const res16 = conformance.verifyWebhookSignature({
    secret: vec.secret,
    header: header16,
    rawBody: body,
    nowSeconds: ts,
    toleranceSeconds: 300,
  });
  assert.equal(res16.valid, true);
  assert.equal(res16.matchedIndex, 15);

  // Body bounds: > 1 MiB, invalid UTF-8 bytes, unpaired surrogates (verifyWebhookSignature & LOW-R2-2 signWebhookPayload)
  const hugeBody = "a".repeat(1_048_577);
  assert.equal(
    conformance.verifyWebhookSignature({ secret: vec.secret, header: vec.header, rawBody: hugeBody, nowSeconds: ts }).reason,
    "invalid_body",
  );
  assert.throws(() => conformance.signWebhookPayload(vec.secret, ts, hugeBody), TypeError);
  assert.equal(conformance.parseWebhookSignatureHeader(`t=${ts},${"a".repeat(4100)}`), null);
  assert.equal(
    conformance.verifyWebhookSignature({ secret: vec.secret, header: vec.header, rawBody: new Uint8Array([0xff, 0xfe]), nowSeconds: ts }).reason,
    "invalid_body",
  );
  assert.equal(
    conformance.verifyWebhookSignature({ secret: vec.secret, header: vec.header, rawBody: "bad\uD800body", nowSeconds: ts }).reason,
    "invalid_body",
  );
});

test("Conformance 1/20: post_signing matches contract.json byte-for-byte", () => {
  const vec = contract.vectors.post_signing;
  const signed = conformance.signRequest({
    apiKey: vec.api_key,
    apiSecret: vec.api_secret,
    timestamp: vec.timestamp,
    method: vec.method,
    path: vec.path,
    query: vec.query,
    body: vec.body,
  });

  assert.equal(signed.bodyHash, vec.body_sha256);
  assert.equal(signed.signature, vec.signature);
  assert.equal(signed.authorization, vec.authorization);
  assert.equal(signed.headers["X-Request-Timestamp"], vec.timestamp);
  assert.equal(signed.headers.Authorization, vec.authorization);
});

test("Conformance 2/20: post_empty_body_signing uses empty bodyHash (never sha256(''))", () => {
  const vec = contract.vectors.post_empty_body_signing;
  const signed = conformance.signRequest({
    apiKey: vec.api_key,
    apiSecret: vec.api_secret,
    timestamp: vec.timestamp,
    method: vec.method,
    path: vec.path,
    query: vec.query,
    body: vec.body,
  });

  assert.equal(signed.bodyHash, "");
  assert.equal(signed.bodyHash, vec.body_sha256);
  assert.equal(signed.signature, vec.signature);
  assert.equal(signed.authorization, vec.authorization);
});

test("Conformance 3/20: get_query_signing matches RFC 3986 sorted query and signature", () => {
  const vec = contract.vectors.get_query_signing;
  const builtQuery = conformance.buildCanonicalQuery({
    status: ["paid_over", "paid"],
    project_id: "prj/a",
    limit: 50,
  });
  assert.equal(builtQuery, vec.query);

  const signed = conformance.signRequest({
    apiKey: vec.api_key,
    apiSecret: vec.api_secret,
    timestamp: vec.timestamp,
    method: vec.method,
    path: vec.path,
    query: builtQuery,
    body: vec.body,
  });

  assert.equal(signed.bodyHash, "");
  assert.equal(signed.signature, vec.signature);
});

test("Conformance 4/20: webhook vector verifies rotation header and rejects tampering/skew", () => {
  const vec = contract.vectors.webhook;
  const ok = conformance.verifyWebhookSignature({
    secret: vec.secret,
    header: vec.header,
    rawBody: vec.raw_body,
    nowSeconds: vec.now,
    toleranceSeconds: vec.tolerance_seconds,
  });

  assert.equal(ok.valid, true);
  assert.equal(ok.timestamp, vec.timestamp);
  assert.equal(ok.matchedSignature, vec.signature);
  assert.equal(ok.matchedIndex, 1);

  const tampered = conformance.verifyWebhookSignature({
    secret: vec.secret,
    header: vec.header,
    rawBody: vec.raw_body.replace("inv_123", "inv_999"),
    nowSeconds: vec.now,
    toleranceSeconds: vec.tolerance_seconds,
  });
  assert.equal(tampered.valid, false);
  assert.equal(tampered.reason, "signature_mismatch");

  const stale = conformance.verifyWebhookSignature({
    secret: vec.secret,
    header: vec.header,
    rawBody: vec.raw_body,
    nowSeconds: vec.now + vec.tolerance_seconds + 1,
    toleranceSeconds: vec.tolerance_seconds,
  });
  assert.equal(stale.valid, false);
  assert.equal(stale.reason, "timestamp_skew");
});

test("Conformance 5–20/20: all 16 ton_webhooks vectors verify, match expected fields, and reject tampered bodies", () => {
  const ton = contract.vectors.ton_webhooks;
  assert.equal(ton.vectors.length, 16, "Expected exactly 16 TON webhook vectors in contract.json");

  for (const vec of ton.vectors) {
    const verified = conformance.verifyWebhookSignature({
      secret: ton.secret,
      header: vec.header,
      rawBody: vec.raw_body,
      nowSeconds: ton.now,
      toleranceSeconds: 300,
    });
    assert.equal(verified.valid, true, `TON vector ${vec.name} must verify`);

    const payload = JSON.parse(vec.raw_body);
    assert.equal(payload.event_id, vec.event_id, `event_id mismatch on ${vec.name}`);
    assert.equal(payload.event_type, vec.event_type, `event_type mismatch on ${vec.name}`);
    assert.equal(payload.version, vec.version, `version mismatch on ${vec.name}`);

    for (const expectation of vec.expect) {
      const actual = getNestedValue(payload.data, expectation.path);
      assert.deepEqual(
        actual,
        expectation.value,
        `Expected ${vec.name} data.${expectation.path.join(".")} === ${JSON.stringify(expectation.value)}`,
      );
    }

    // Tampered body must be rejected for every single vector
    const tamperedBody = `${vec.raw_body} `;
    const tampered = conformance.verifyWebhookSignature({
      secret: ton.secret,
      header: vec.header,
      rawBody: tamperedBody,
      nowSeconds: ton.now,
      toleranceSeconds: 300,
    });
    assert.equal(tampered.valid, false, `Tampered TON vector ${vec.name} must fail`);
    assert.equal(tampered.reason, "signature_mismatch", `Tampered TON vector ${vec.name} reason`);
  }
});
