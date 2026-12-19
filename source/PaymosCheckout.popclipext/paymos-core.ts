/**
 * Pure local helpers for Paymos Checkout PopClip extension.
 * Runs 100% offline inside PopClip's JavaScriptCore sandbox with zero network calls.
 */

export const PAYMOS_CHECKOUT_ORIGIN = "https://checkout.paymos.io";
export const PAYMOS_CHECKOUT_HOST = "checkout.paymos.io";
export const PAYMOS_SHORT_CHECKOUT_HOST = "pay.paymos.io";

/** Four supported stablecoins (2 invoice decimal places). */
export const PAYMOS_STABLECOINS = ["USDT", "USDC", "USD1", "DAI"] as const;

/** One supported gold-backed asset (6 invoice decimal places). */
export const PAYMOS_GOLD_BACKED_ASSETS = ["XAUT"] as const;

/** Exact decimal places for the 5 supported crypto assets. */
export const PAYMOS_CRYPTO_DECIMALS: Readonly<Record<string, number>> =
  Object.freeze({
    USDT: 2,
    USDC: 2,
    USD1: 2,
    DAI: 2,
    XAUT: 6,
  });

/**
 * Canonical 45 ISO 4217 fiat currencies supported by Paymos, mapped to their
 * exact minor-unit decimal precision.
 */
export const PAYMOS_FIAT_MINOR_UNITS: Readonly<Record<string, number>> =
  Object.freeze({
    // Zero-decimal currencies (4)
    JPY: 0,
    KRW: 0,
    VND: 0,
    CLP: 0,
    // Three-decimal currencies (2)
    BHD: 3,
    KWD: 3,
    // Two-decimal currencies (39)
    USD: 2,
    EUR: 2,
    GBP: 2,
    CHF: 2,
    CAD: 2,
    AUD: 2,
    NZD: 2,
    PLN: 2,
    CZK: 2,
    DKK: 2,
    SEK: 2,
    NOK: 2,
    HUF: 2,
    RUB: 2,
    UAH: 2,
    GEL: 2,
    CNY: 2,
    HKD: 2,
    INR: 2,
    IDR: 2,
    MYR: 2,
    PHP: 2,
    THB: 2,
    PKR: 2,
    SGD: 2,
    BRL: 2,
    MXN: 2,
    ARS: 2,
    TRY: 2,
    AED: 2,
    ILS: 2,
    NGN: 2,
    ZAR: 2,
    BDT: 2,
    BMD: 2,
    LKR: 2,
    MMK: 2,
    SAR: 2,
    TWD: 2,
  });

/** All 13 supported mainnet deposit networks. */
export const PAYMOS_DEPOSIT_NETWORKS = [
  "TRC20",
  "ERC20",
  "BEP20",
  "POLYGON",
  "ARBITRUM",
  "OPTIMISM",
  "BASE",
  "TON",
  "AVAX",
  "SOL",
  "NEAR",
  "SUI",
  "PLASMA",
] as const;

/** Networks that accept deposits only (withdrawals support the other 11 networks). */
export const PAYMOS_DEPOSIT_ONLY_NETWORKS: ReadonlySet<string> = new Set([
  "NEAR",
  "SUI",
]);

/** Builds a case-insensitive regex pattern for an ASCII literal without global `/i`. */
function ciLiteral(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\A-Za-z]/g, (ch) => {
    if (/[A-Za-z]/.test(ch)) {
      return `[${ch.toUpperCase()}${ch.toLowerCase()}]`;
    }
    return `\\${ch}`;
  });
}

const MAX_URL_LENGTH = 512;
const INVOICE_ID_URL_RE = /^[A-Za-z0-9_-]{1,128}$/;
const BARE_INVOICE_ID_RE = /^inv_[A-Za-z0-9_-]{4,124}$/;
const DISALLOWED_URL_CHARS_RE = /[\u0000-\u0020\u007f-\uffff\\<>"'`?%#]/;
const RAW_AUTHORITY_FORBIDDEN_RE = /[@:[\]\\]/;

/**
 * Forbidden control characters in checkout selections:
 * all C0 controls except TAB/LF/CR, plus DEL, C1 controls, and U+2028/U+2029.
 */
const FORBIDDEN_SELECTION_CONTROL_RE =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/;

/** Rejects CR/LF immediately followed by URL-smuggling continuations (`?`, `#`, `/`, `\`, `@`, `:`, `%`, `..`). Strictly O(N). */
const NEWLINE_SMUGGLE_RE = /[\r\n][ \t]*(?:[?#/\\@:%]|\.\.)/;

/** Rejects non-`://` URI schemes and colon-only http:/https: without `//`. */
const NON_HIERARCHICAL_SCHEME_RE =
  /(?:^|[^A-Za-z0-9_-])(?:(?:javascript|data|vbscript|file|blob|about|mailto):|https?:(?!\/\/))/i;

/** Schemeless host/path, localhost, IPv4, or user@host URL token. */
const SCHEMELESS_URL_TOKEN_RE =
  /^(?:[A-Za-z0-9._-]+@)?(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,63})(?::[0-9]*)?[/?#]/i;

/**
 * Anchored secret prefix detector: requires start-of-string or a non-alphanumeric
 * boundary so `_sk_live_abc` / `inv_sk_test_123` / `whsec_abc` / `wgt_abc` are
 * rejected while ordinary identifiers like `inv_orders_test_123`, `inv_users_live_789`,
 * `inv_Park_test_42`, `inv_task_live_123`, and `inv_disk_test_456` are accepted.
 */
const EMBEDDED_SECRET_MARKER_RE =
  /(?:^|[^A-Za-z0-9])(?:(?:pk|rk|sk|rs)_(?:live|test)_|whsec_|wgt_)/i;

const CHECKOUT_PATH_RE = /^\/invoice\/([A-Za-z0-9_-]{1,128})$/;
const SHORT_PATH_RE = /^\/i\/([A-Za-z0-9_-]{1,128})$/;

const ALL_SUPPORTED_CURRENCIES_PATTERN =
  "USDT|USDC|USD1|DAI|XAUT|USD|EUR|GBP|CHF|CAD|AUD|NZD|PLN|CZK|DKK|SEK|NOK|HUF|RUB|UAH|GEL|CNY|HKD|INR|IDR|MYR|PHP|THB|PKR|SGD|BRL|MXN|ARS|TRY|AED|ILS|NGN|ZAR|BDT|BMD|LKR|MMK|SAR|TWD|JPY|KRW|VND|CLP|BHD|KWD";

const CHECKOUT_URL_PATTERN = `https:\\/\\/(?:${ciLiteral(PAYMOS_CHECKOUT_HOST)}\\/invoice\\/|${ciLiteral(PAYMOS_SHORT_CHECKOUT_HOST)}\\/i\\/)[A-Za-z0-9_-]{1,128}(?=$|[\\s)"'\\]\\}>,;:]|\\.(?!\\.))`;
const BARE_INVOICE_PATTERN =
  "(?:^|[^A-Za-z0-9_:/.-])inv_[A-Za-z0-9_-]{4,124}(?=$|[^A-Za-z0-9_/?#%.-]|\\.(?![A-Za-z0-9_./-]))";

const NETWORK_TOKEN_RE =
  /(?:^|[^A-Za-z0-9_])(TRC20|ERC20|BEP20|POLYGON|ARBITRUM|OPTIMISM|BASE|TON|AVAX|SOL|NEAR|SUI|PLASMA)(?=$|[^A-Za-z0-9_])/;

const AMOUNT_CURRENCY_RE = new RegExp(
  `(?:^|[^A-Za-z0-9_.])([0-9]+(?:\\.[0-9]+)?)[ \\t]+(${ALL_SUPPORTED_CURRENCIES_PATTERN})(?=$|[^A-Za-z0-9_])`,
);

const JSON_AMOUNT_RE = /"amount"\s*:\s*"([0-9]+(?:\.[0-9]+)?)"/;
const JSON_CURRENCY_RE = new RegExp(
  `"currency"\\s*:\\s*"(${ALL_SUPPORTED_CURRENCIES_PATTERN})"`,
);

/**
 * Matches selected text containing a Paymos Checkout URL (case-insensitive host)
 * or bare Paymos invoice ID. Used as the static action trigger regex in Config.ts.
 */
export const CHECKOUT_ACTION_REGEX = new RegExp(
  `(?:^|[\\s("'\\[<\\{])${CHECKOUT_URL_PATTERN}|${BARE_INVOICE_PATTERN}`,
);

/**
 * Matches selected text containing a Paymos Checkout URL (case-insensitive host),
 * bare invoice ID, explicit Paymos currency amount, or JSON payload with `amount`
 * and `currency` in either key order.
 */
export const INSPECT_ACTION_REGEX = new RegExp(
  `(?:^|[\\s("'\\[<\\{])${CHECKOUT_URL_PATTERN}|${BARE_INVOICE_PATTERN}|(?:^|[^A-Za-z0-9_.])[0-9]+(?:\\.[0-9]+)?[ \\t]+(?:${ALL_SUPPORTED_CURRENCIES_PATTERN})(?=$|[^A-Za-z0-9_])|"amount"\\s*:\\s*"[0-9]+(?:\\.[0-9]+)?"[\\s\\S]{0,160}"currency"\\s*:\\s*"(?:${ALL_SUPPORTED_CURRENCIES_PATTERN})"|"currency"\\s*:\\s*"(?:${ALL_SUPPORTED_CURRENCIES_PATTERN})"[\\s\\S]{0,160}"amount"\\s*:\\s*"[0-9]+(?:\\.[0-9]+)?"`,
);

const BEARER_PROSE_WORDS: ReadonlySet<string> = new Set([
  "authentication",
  "authorization",
  "auth",
  "token",
  "tokens",
  "header",
  "headers",
  "scheme",
  "schemes",
  "credential",
  "credentials",
  "access",
  "format",
  "flow",
  "prefix",
  "string",
  "value",
  "mode",
  "type",
  "based",
  "only",
  "key",
  "keys",
  "bond",
  "bonds",
  "instrument",
  "instruments",
  "share",
  "shares",
  "check",
  "cheque",
  "certificate",
]);

const BEARER_PROSE_PATTERN = Array.from(BEARER_PROSE_WORDS)
  .map((w) => ciLiteral(w))
  .join("|");

const KEY_PREFIX_CI = `(?:(?:${ciLiteral("sk")}|${ciLiteral("pk")}|${ciLiteral("rk")}|${ciLiteral("rs")})_(?:${ciLiteral("live")}|${ciLiteral("test")})|${ciLiteral("whsec")}|${ciLiteral("wgt")})`;

const HMAC_CI = ciLiteral("HMAC-SHA256");
const WEBHOOK_HDR_CI = ciLiteral("X-Webhook-Signature");
const AUTH_HDR_CI = ciLiteral("Authorization");
const BEARER_CI = ciLiteral("Bearer");
const BASIC_CI = ciLiteral("Basic");
const TOKEN_CI = ciLiteral("Token");
const T_EQ_CI = ciLiteral("t=");
const V1_EQ_CI = ciLiteral("v1=");
const REDACTED_CI = ciLiteral("[REDACTED]");
const REDACTED_TAG_CI = `\\[${ciLiteral("REDACTED")}(?:_[A-Za-z0-9_]+)?\\]`;

/**
 * Strictly linear O(N) trigger regex matching:
 * - Paymos API/payout/widget/webhook keys (case-insensitive, non-alphanumeric left boundary)
 * - HMAC-SHA256 headers including masked `*`, partial `[REDACTED]`, JSON-escaped `\/`, percent-encoded `%XX`
 * - X-Webhook-Signature `t=...,v1=...` credential values (case-insensitive, preserving prose & trailing log fields)
 * - Standalone `t=...,v1=...` webhook signatures (full 64-hex or partial `[REDACTED]`, ignoring 68+ hex)
 * - Authorization header with Bearer/Basic/Token credentials and standalone Bearer tokens
 *   (while preserving prose such as "Bearer authentication" and trailing delimiters).
 */
export const REDACT_ACTION_REGEX = new RegExp(
  [
    // 1. Standalone Paymos key/secret tokens (strict [^A-Za-z0-9] left boundary, excludes masked `****`)
    `(?:^|[^A-Za-z0-9])${KEY_PREFIX_CI}_[A-Za-z0-9_-]+`,
    // 2. HMAC-SHA256 <key-or-masked-or-partial>:<sig-or-partial> (disjoint linear char classes)
    `\\b${HMAC_CI}[ \\t]+(?:[A-Za-z0-9_*-]|${REDACTED_TAG_CI})+:(?:[A-Za-z0-9+/=_-]|\\\\\\/|%[0-9A-Fa-f]{2}|${REDACTED_TAG_CI})+`,
    // 3. X-Webhook-Signature with unredacted or partially redacted v1= value (case-insensitive)
    `\\b${WEBHOOK_HDR_CI}(?:\\\\?"|[ \\t])*[:=](?:\\\\?"|[ \\t])*${T_EQ_CI}[0-9]{1,15}(?:[ \\t]*,[ \\t]*${V1_EQ_CI}${REDACTED_CI}(?=$|[^A-Za-z0-9_\\[-]))*[ \\t]*,[ \\t]*${V1_EQ_CI}(?!${REDACTED_CI}(?=$|[^A-Za-z0-9_\\[-]))(?:[A-Za-z0-9_-]|${REDACTED_CI})+`,
    // 4. Standalone t=<unix>,v1=<64-hex or partial [REDACTED]> (supports leading short hex, rejects >64-hex)
    `(?:^|[^A-Za-z0-9_])${T_EQ_CI}[0-9]{1,15}(?:,${V1_EQ_CI}(?:[0-9a-fA-F]|${REDACTED_CI})+)*,${V1_EQ_CI}(?:[0-9a-fA-F]{64}(?=$|[^0-9a-fA-F\\[])|[0-9a-fA-F]+${REDACTED_CI}[0-9a-fA-F]*|${REDACTED_CI}[0-9a-fA-F]+)`,
    // 5. Explicit Authorization header with Bearer / Basic / Token credential (supports `.`-prefixed tokens & trailing delims)
    `\\b${AUTH_HDR_CI}(?:\\\\?"|[ \\t])*[:=](?:\\\\?"|[ \\t])*(?:${BEARER_CI}|${BASIC_CI}|${TOKEN_CI})[ \\t]+(?!${REDACTED_TAG_CI}(?=[.!?:,);}]*(?:$|[\\s"'\\\\])))[.!?:,);}]*[^\\s"'\\\\.!?:,);}]`,
    // 6. Standalone Bearer <token> (excludes prose words and short all-lowercase words, supports `.`-prefixed tokens)
    `\\b${BEARER_CI}[ \\t]+(?!${REDACTED_TAG_CI}(?=[.!?:,);}]*(?:$|[\\s"'\\\\])))(?!(?:${BEARER_PROSE_PATTERN})(?=[.!?:,);}]*(?:$|[\\s"'\\\\])))(?![a-z]{1,20}(?=[.!?:,);}]*(?:$|[\\s"'\\\\])))[.!?:,);}]*[^\\s"'\\\\.!?:,);}]`,
  ].join("|"),
);

// Disjoint character sets in every pattern below guarantee strictly linear O(N) execution.
const HMAC_HEADER_VALUE_RE =
  /\bHMAC-SHA256[ \t]+(?:[A-Za-z0-9_*-]|\[REDACTED(?:_[A-Z0-9_]+)?\])+:(?:[A-Za-z0-9+/=_-]|\\\/|%[0-9A-Fa-f]{2}|\[REDACTED(?:_[A-Z0-9_]+)?\])+/gi;

const WEBHOOK_HEADER_VALUE_RE =
  /(\bX-Webhook-Signature(?:\\?"|[ \t])*[:=](?:\\?"|[ \t])*)(t=[0-9]{1,15}(?:[ \t]*,[ \t]*v1=(?:[A-Za-z0-9_-]|\[REDACTED\])+)+)/gi;

const STANDALONE_WEBHOOK_SIG_RE =
  /(^|[^A-Za-z0-9_])(t=[0-9]{1,15}(?:,v1=(?:[0-9a-fA-F]|\[REDACTED\])+)+)/gi;

const AUTH_SCHEME_HEADER_RE = new RegExp(
  `(\\b${AUTH_HDR_CI}(?:\\\\?"|[ \\t])*[:=](?:\\\\?"|[ \\t])*)(${BEARER_CI}|${BASIC_CI}|${TOKEN_CI})([ \\t]+)([^\\s"'\\\\]+(?:\\\\\\/[^\\s"'\\\\]+)*)`,
  "g",
);

const STANDALONE_BEARER_RE = new RegExp(
  `(\\b${BEARER_CI})([ \\t]+)([^\\s"'\\\\]+(?:\\\\\\/[^\\s"'\\\\]+)*)`,
  "g",
);

const STANDALONE_KEY_RE =
  /(^|[^A-Za-z0-9])((?:(?:sk|pk|rk|rs)_(?:live|test)|whsec|wgt)_[A-Za-z0-9_-]+)/gi;

const EXACT_REDACTED_RE = /^\[REDACTED(?:_[A-Z0-9_]+)?\]$/i;
const LOWERCASE_SHORT_WORD_RE = /^[a-z]{1,20}$/;

const LEADING_WRAP_CHARS: ReadonlySet<string> = new Set([
  "(",
  '"',
  "'",
  "[",
  "<",
  "{",
  " ",
  "\t",
  "\r",
  "\n",
]);
const TRAILING_WRAP_CHARS: ReadonlySet<string> = new Set([
  ")",
  '"',
  "'",
  "]",
  "}",
  ">",
  ",",
  ";",
  ":",
  " ",
  "\t",
  "\r",
  "\n",
]);
const BEARER_TRAILING_DELIMS: ReadonlySet<string> = new Set([
  ".",
  "!",
  "?",
  ":",
  ",",
  ")",
  ";",
  "}",
]);

const HAS_OWN = Object.prototype.hasOwnProperty;

function hasOwn(obj: Readonly<Record<string, unknown>>, key: string): boolean {
  return HAS_OWN.call(obj, key);
}

export interface CheckoutTarget {
  invoiceId: string;
  checkoutUrl: string;
  sourceUrl: string | null;
  sourceKind: "checkout_url" | "short_url" | "invoice_id";
}

export interface AmountInspection {
  amount: string;
  currency: string;
  kind: "stablecoin" | "gold_backed" | "fiat";
  maxDecimals: number;
  valid: boolean;
  reason?: string;
}

export interface PaymosInspection {
  summary: string;
  checkout?: CheckoutTarget;
  amount?: AmountInspection;
  network?: {
    code: string;
    depositOnly: boolean;
  };
}

export interface RedactionResult {
  text: string;
  redactedCount: number;
  changed: boolean;
}

export function isValidInvoiceId(invoiceId: string): boolean {
  if (typeof invoiceId !== "string" || !INVOICE_ID_URL_RE.test(invoiceId)) {
    return false;
  }
  return !EMBEDDED_SECRET_MARKER_RE.test(invoiceId);
}

export function isValidBareInvoiceId(invoiceId: string): boolean {
  if (typeof invoiceId !== "string" || !BARE_INVOICE_ID_RE.test(invoiceId)) {
    return false;
  }
  return !EMBEDDED_SECRET_MARKER_RE.test(invoiceId);
}

/**
 * Builds the canonical hosted Paymos Checkout URL for a verified invoice ID.
 */
export function buildSafeCheckoutUrl(invoiceId: string): string | null {
  if (!isValidInvoiceId(invoiceId)) {
    return null;
  }
  return `${PAYMOS_CHECKOUT_ORIGIN}/invoice/${invoiceId}`;
}

/**
 * Strictly validates a Paymos hosted checkout URL:
 * - Requires exact `https://` scheme (lowercase)
 * - Allows only `checkout.paymos.io/invoice/{id}` or `pay.paymos.io/i/{id}` (case-insensitive host)
 * - Rejects credentials (`@`), ports (`:443`, `:8080`, empty `:`), queries (`?`),
 *   fragments (`#`), percent-encoding (`%`), backslashes (`\`), path traversal,
 *   extra path segments, non-ASCII/control characters, and anchored embedded secrets.
 */
export function parseSafeCheckoutUrl(raw: string): CheckoutTarget | null {
  if (
    typeof raw !== "string" ||
    raw.length === 0 ||
    raw.length > MAX_URL_LENGTH
  ) {
    return null;
  }
  if (DISALLOWED_URL_CHARS_RE.test(raw)) {
    return null;
  }
  if (EMBEDDED_SECRET_MARKER_RE.test(raw)) {
    return null;
  }
  if (!raw.startsWith("https://")) {
    return null;
  }

  const afterScheme = raw.slice("https://".length);
  const slashIndex = afterScheme.indexOf("/");
  if (slashIndex <= 0) {
    return null;
  }

  const rawAuthority = afterScheme.slice(0, slashIndex);
  const rawPath = afterScheme.slice(slashIndex);

  if (RAW_AUTHORITY_FORBIDDEN_RE.test(rawAuthority)) {
    return null;
  }

  const host = rawAuthority.toLowerCase();
  let invoiceId: string | null = null;
  let sourceKind: "checkout_url" | "short_url";

  if (host === PAYMOS_CHECKOUT_HOST) {
    const match = CHECKOUT_PATH_RE.exec(rawPath);
    if (!match) {
      return null;
    }
    invoiceId = match[1];
    sourceKind = "checkout_url";
  } else if (host === PAYMOS_SHORT_CHECKOUT_HOST) {
    const match = SHORT_PATH_RE.exec(rawPath);
    if (!match) {
      return null;
    }
    invoiceId = match[1];
    sourceKind = "short_url";
  } else {
    return null;
  }

  if (!isValidInvoiceId(invoiceId)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.hostname.toLowerCase() !== host ||
    parsed.pathname !== rawPath
  ) {
    return null;
  }

  const checkoutUrl = buildSafeCheckoutUrl(invoiceId);
  if (!checkoutUrl) {
    return null;
  }

  return {
    invoiceId,
    checkoutUrl,
    sourceUrl: `https://${host}${rawPath}`,
    sourceKind,
  };
}

export function isSafeCheckoutUrl(raw: string): boolean {
  return parseSafeCheckoutUrl(raw) !== null;
}

/**
 * Strips outer grouping punctuation and at most one trailing sentence period `.`
 * in strictly linear O(N) time (never stripping `..`).
 */
function stripWrappingTokenPunctuation(token: string): string {
  let start = 0;
  let end = token.length;
  while (start < end && LEADING_WRAP_CHARS.has(token.charAt(start))) {
    start += 1;
  }
  while (end > start && TRAILING_WRAP_CHARS.has(token.charAt(end - 1))) {
    end -= 1;
  }
  let out = token.slice(start, end);
  if (out.endsWith(".") && !out.endsWith("..")) {
    out = out.slice(0, -1);
  }
  return out;
}

function isInvoiceIdChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 45 // -
  );
}

function isAlphaNumOrUnderscore(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isDisallowedAdjacentChar(ch: string): boolean {
  return (
    ch === "@" ||
    ch === ":" ||
    ch === "?" ||
    ch === "#" ||
    ch === "%" ||
    ch === "\\" ||
    ch === "/"
  );
}

/**
 * Strictly linear O(N) scan of a single non-URL token for a safe bare `inv_...` ID.
 * Returns `{ status: "unsafe" }` if an `inv_` token is attached to unsafe URL/path
 * delimiters or contains an anchored secret marker.
 */
function scanTokenForBareInvoiceId(
  rawToken: string,
): { status: "none" } | { status: "unsafe" } | { status: "found"; target: CheckoutTarget } {
  // Fail closed when URL/path/credential delimiters appear anywhere alongside `inv_` in the same token.
  if (
    rawToken.includes("?") ||
    rawToken.includes("#") ||
    rawToken.includes("//") ||
    rawToken.includes("\\") ||
    rawToken.includes("@")
  ) {
    return { status: "unsafe" };
  }

  let foundTarget: CheckoutTarget | null = null;
  let pos = 0;

  while (pos < rawToken.length) {
    const idx = rawToken.indexOf("inv_", pos);
    if (idx === -1) {
      break;
    }

    let end = idx + 4;
    while (end < rawToken.length && isInvoiceIdChar(rawToken.charCodeAt(end))) {
      end += 1;
    }

    if (idx > 0) {
      const prevCode = rawToken.charCodeAt(idx - 1);
      if (isAlphaNumOrUnderscore(prevCode)) {
        pos = end;
        continue;
      }
      const prevChar = rawToken.charAt(idx - 1);
      if (
        isDisallowedAdjacentChar(prevChar) ||
        prevChar === "." ||
        prevChar === "]" ||
        (prevChar === "-" && idx >= 2 && rawToken.charAt(idx - 2) === "]")
      ) {
        return { status: "unsafe" };
      }
    }

    if (end < rawToken.length) {
      const nextChar = rawToken.charAt(end);
      if (isDisallowedAdjacentChar(nextChar)) {
        return { status: "unsafe" };
      }
      if (nextChar === "[" && rawToken.slice(end, end + 9).toUpperCase() === "[REDACTED") {
        return { status: "unsafe" };
      }
      if (nextChar === ".") {
        const afterDot = end + 1 < rawToken.length ? rawToken.charAt(end + 1) : "";
        if (
          afterDot === "." ||
          afterDot === "/" ||
          afterDot === "-" ||
          (afterDot.length === 1 && isAlphaNumOrUnderscore(afterDot.charCodeAt(0)))
        ) {
          return { status: "unsafe" };
        }
      }
    }

    const candidateId = rawToken.slice(idx, end);
    if (EMBEDDED_SECRET_MARKER_RE.test(candidateId)) {
      return { status: "unsafe" };
    }

    if (isValidBareInvoiceId(candidateId) && !foundTarget) {
      const checkoutUrl = buildSafeCheckoutUrl(candidateId);
      if (checkoutUrl) {
        foundTarget = {
          invoiceId: candidateId,
          checkoutUrl,
          sourceUrl: null,
          sourceKind: "invoice_id",
        };
      }
    }

    pos = end;
  }

  return foundTarget ? { status: "found", target: foundTarget } : { status: "none" };
}

/**
 * Extracts a safe Paymos Checkout target from selected text in strictly linear O(N) time.
 * Fails closed on:
 * - Forbidden control characters (C0 except TAB/LF/CR, DEL, C1, U+2028/U+2029)
 * - Newline-smuggled query/fragment/path continuations (`\r\n?evil=1`)
 * - Non-`://` URI schemes (`javascript:`, `data:`, etc.)
 * - Schemeless URLs (`paymos.io?a=1&id=inv_12345`, `evil.example/inv_12345`)
 * - Double-dot suffixes (`..`)
 * - Any non-Paymos or invalid URL token mixed with a valid URL or invoice ID.
 */
export function extractCheckoutTarget(
  selectedText: string,
): CheckoutTarget | null {
  if (typeof selectedText !== "string") {
    return null;
  }
  if (FORBIDDEN_SELECTION_CONTROL_RE.test(selectedText)) {
    return null;
  }
  if (NEWLINE_SMUGGLE_RE.test(selectedText)) {
    return null;
  }
  if (NON_HIERARCHICAL_SCHEME_RE.test(selectedText)) {
    return null;
  }

  const trimmed = selectedText.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const tokens = trimmed.split(/[ \t\r\n]+/);
  let foundUrlTarget: CheckoutTarget | null = null;
  let foundBareTarget: CheckoutTarget | null = null;

  for (let i = 0; i < tokens.length; i += 1) {
    const rawToken = tokens[i];
    const candidate = stripWrappingTokenPunctuation(rawToken);
    if (candidate.length === 0) {
      continue;
    }

    const isUrlLike =
      candidate.includes("://") ||
      candidate.startsWith("//") ||
      /^https?:/i.test(candidate) ||
      /paymos\.io/i.test(candidate) ||
      SCHEMELESS_URL_TOKEN_RE.test(candidate);

    if (isUrlLike) {
      if (rawToken.includes("..")) {
        return null;
      }
      const parsed = parseSafeCheckoutUrl(candidate);
      if (!parsed) {
        return null;
      }
      if (!foundUrlTarget) {
        foundUrlTarget = parsed;
      }
      continue;
    }

    if (rawToken.includes("inv_")) {
      const scan = scanTokenForBareInvoiceId(rawToken);
      if (scan.status === "unsafe") {
        return null;
      }
      if (scan.status === "found" && !foundBareTarget) {
        foundBareTarget = scan.target;
      }
    }
  }

  return foundUrlTarget ?? foundBareTarget;
}

/**
 * Validates an amount string against Paymos's supported 5 crypto assets and
 * 45 ISO 4217 fiat currencies with exact minor-unit decimal precision.
 */
export function inspectPaymosAmount(
  amount: string,
  currency: string,
): AmountInspection | null {
  if (typeof amount !== "string" || typeof currency !== "string") {
    return null;
  }
  const code = currency.trim();
  const cleanAmount = amount.trim();

  let kind: "stablecoin" | "gold_backed" | "fiat";
  let maxDecimals: number;

  if (hasOwn(PAYMOS_CRYPTO_DECIMALS, code)) {
    maxDecimals = PAYMOS_CRYPTO_DECIMALS[code];
    kind = code === "XAUT" ? "gold_backed" : "stablecoin";
  } else if (hasOwn(PAYMOS_FIAT_MINOR_UNITS, code)) {
    maxDecimals = PAYMOS_FIAT_MINOR_UNITS[code];
    kind = "fiat";
  } else {
    return null;
  }

  if (!/^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]+)?$/.test(cleanAmount)) {
    return {
      amount: cleanAmount,
      currency: code,
      kind,
      maxDecimals,
      valid: false,
      reason: "must be a positive decimal without leading zeros",
    };
  }

  const dotIndex = cleanAmount.indexOf(".");
  const fractionDigits =
    dotIndex === -1 ? 0 : cleanAmount.length - dotIndex - 1;
  if (fractionDigits > maxDecimals) {
    return {
      amount: cleanAmount,
      currency: code,
      kind,
      maxDecimals,
      valid: false,
      reason: `${code} allows at most ${maxDecimals} decimal ${maxDecimals === 1 ? "place" : "places"}`,
    };
  }

  const numeric = Number(cleanAmount);
  if (!Number.isFinite(numeric) || numeric <= 0 || !/[1-9]/.test(cleanAmount)) {
    return {
      amount: cleanAmount,
      currency: code,
      kind,
      maxDecimals,
      valid: false,
      reason: "amount must be greater than zero",
    };
  }

  return {
    amount: cleanAmount,
    currency: code,
    kind,
    maxDecimals,
    valid: true,
  };
}

/**
 * Inspects selected text locally for a Paymos invoice target, currency amount,
 * and optional deposit/withdrawal network without echoing any secret tokens.
 */
export function inspectPaymosSelection(
  selectedText: string,
): PaymosInspection | null {
  if (typeof selectedText !== "string" || selectedText.trim().length === 0) {
    return null;
  }

  // Redact before inspecting prose so secrets are never echoed in HUD text.
  const safeText = redactPaymosSecrets(selectedText).text;
  const checkout = extractCheckoutTarget(safeText) ?? undefined;

  let amountInfo: AmountInspection | undefined;
  const amountMatch = AMOUNT_CURRENCY_RE.exec(safeText);
  if (amountMatch) {
    amountInfo = inspectPaymosAmount(amountMatch[1], amountMatch[2]) ?? undefined;
  } else {
    const jsonAmt = JSON_AMOUNT_RE.exec(safeText);
    const jsonCur = JSON_CURRENCY_RE.exec(safeText);
    if (jsonAmt && jsonCur) {
      amountInfo = inspectPaymosAmount(jsonAmt[1], jsonCur[1]) ?? undefined;
    }
  }

  let networkInfo: { code: string; depositOnly: boolean } | undefined;
  const networkMatch = NETWORK_TOKEN_RE.exec(safeText);
  if (networkMatch) {
    const code = networkMatch[1];
    networkInfo = {
      code,
      depositOnly: PAYMOS_DEPOSIT_ONLY_NETWORKS.has(code),
    };
  }

  if (!checkout && !amountInfo) {
    return null;
  }

  const parts: string[] = [];
  if (checkout) {
    parts.push(`Invoice ${checkout.invoiceId}`);
    if (!amountInfo) {
      parts.push(checkout.checkoutUrl);
    }
  }
  if (amountInfo) {
    const kindLabel =
      amountInfo.kind === "gold_backed"
        ? "gold-backed"
        : amountInfo.kind === "stablecoin"
          ? "stablecoin"
          : "fiat";
    if (amountInfo.valid) {
      parts.push(
        `${amountInfo.amount} ${amountInfo.currency} (${kindLabel}, ${amountInfo.maxDecimals}dp)`,
      );
    } else {
      parts.push(
        `${amountInfo.amount} ${amountInfo.currency} — invalid (${amountInfo.reason})`,
      );
    }
  }
  if (networkInfo) {
    parts.push(
      networkInfo.depositOnly
        ? `${networkInfo.code} (deposit-only)`
        : `${networkInfo.code} (deposit & withdrawal)`,
    );
  }

  return {
    summary: parts.join(" · "),
    checkout,
    amount: amountInfo,
    network: networkInfo,
  };
}

function replacementForKey(token: string): string {
  const lower = token.toLowerCase();
  if (lower.startsWith("sk_")) {
    return "[REDACTED_PAYMOS_SECRET]";
  }
  if (lower.startsWith("pk_")) {
    return "[REDACTED_PAYMOS_KEY]";
  }
  if (lower.startsWith("rk_")) {
    return "[REDACTED_PAYMOS_PAYOUT_KEY]";
  }
  if (lower.startsWith("rs_")) {
    return "[REDACTED_PAYMOS_PAYOUT_SECRET]";
  }
  if (lower.startsWith("wgt_")) {
    return "[REDACTED_PAYMOS_WIDGET_KEY]";
  }
  return "[REDACTED_PAYMOS_WEBHOOK_SECRET]";
}

function splitTrailingPunctuation(rawToken: string): {
  core: string;
  trailing: string;
} {
  let end = rawToken.length;
  while (end > 0 && BEARER_TRAILING_DELIMS.has(rawToken.charAt(end - 1))) {
    end -= 1;
  }
  return {
    core: rawToken.slice(0, end),
    trailing: rawToken.slice(end),
  };
}

function isStandaloneBearerProse(tokenCore: string): boolean {
  if (tokenCore.length === 0 || EXACT_REDACTED_RE.test(tokenCore)) {
    return true;
  }
  if (BEARER_PROSE_WORDS.has(tokenCore.toLowerCase())) {
    return true;
  }
  return LOWERCASE_SHORT_WORD_RE.test(tokenCore);
}

/**
 * Locally redacts Paymos API keys, signing secrets, widget keys, webhook secrets,
 * HMAC-SHA256 authorization headers (full or partially `[REDACTED]`, JSON-escaped `\/`,
 * percent-encoded `%XX`), Bearer/Basic/Token credentials, and `X-Webhook-Signature`
 * `t=...,v1=...` values in strictly linear O(N) time while avoiding false positives
 * on identifiers like `orders_test_`, `users_live_`, `Park_test_`, `task_live_`,
 * `disk_test_`, `pk_test_****.`, or prose like `"Bearer authentication"`.
 */
export function redactPaymosSecrets(inputText: string): RedactionResult {
  if (typeof inputText !== "string" || inputText.length === 0) {
    return { text: inputText ?? "", redactedCount: 0, changed: false };
  }

  let redactedCount = 0;
  let output = inputText;

  // 1. Redact HMAC-SHA256 <key-or-partial>:<sig-or-partial> headers first.
  output = output.replace(HMAC_HEADER_VALUE_RE, () => {
    redactedCount += 1;
    return "HMAC-SHA256 [REDACTED]";
  });

  // 2. Redact only `t=...,v1=...` credential values after X-Webhook-Signature (preserving prose & trailing log context).
  output = output.replace(
    WEBHOOK_HEADER_VALUE_RE,
    (_full, prefix: string, value: string) => {
      const replaced = value.replace(
        /(,[ \t]*v1=)((?:[A-Za-z0-9_-]|\[REDACTED\])+)/gi,
        (segFull, segPrefix: string, sigVal: string) => {
          if (sigVal.toUpperCase() === "[REDACTED]") {
            return segFull;
          }
          redactedCount += 1;
          return `${segPrefix}[REDACTED]`;
        },
      );
      return `${prefix}${replaced}`;
    },
  );

  // 3. Redact standalone Paymos webhook signature values (`t=<unix>,v1=<64-hex or partial [REDACTED]>`).
  output = output.replace(
    STANDALONE_WEBHOOK_SIG_RE,
    (fullMatch, lead: string, sigValue: string) => {
      const v1Matches = sigValue.match(/,v1=(?:[0-9a-fA-F]|\[REDACTED\])+/gi);
      if (!v1Matches) {
        return fullMatch;
      }
      const hasSecretV1 = v1Matches.some((item) => {
        const val = item.slice(4);
        const upperVal = val.toUpperCase();
        if (upperVal === "[REDACTED]") {
          return false;
        }
        return (
          /^[0-9a-fA-F]{64}$/.test(val) ||
          (upperVal.includes("[REDACTED]") && /[0-9a-fA-F]/.test(val))
        );
      });
      if (!hasSecretV1) {
        return fullMatch;
      }
      const replaced = sigValue.replace(
        /(,v1=)((?:[0-9a-fA-F]|\[REDACTED\])+)/gi,
        (segFull, segPrefix: string, sigVal: string) => {
          if (sigVal.toUpperCase() === "[REDACTED]") {
            return segFull;
          }
          redactedCount += 1;
          return `${segPrefix}[REDACTED]`;
        },
      );
      return `${lead}${replaced}`;
    },
  );

  // 4. Redact explicit Authorization header Bearer / Basic / Token credentials.
  output = output.replace(
    AUTH_SCHEME_HEADER_RE,
    (fullMatch, prefix: string, scheme: string, sep: string, rawToken: string) => {
      const { core, trailing } = splitTrailingPunctuation(rawToken);
      if (core.length === 0 || EXACT_REDACTED_RE.test(core)) {
        return fullMatch;
      }
      redactedCount += 1;
      return `${prefix}${scheme}${sep}[REDACTED]${trailing}`;
    },
  );

  // 5. Redact standalone Bearer <token> (preserving prose like "Bearer authentication" and trailing punctuation).
  output = output.replace(
    STANDALONE_BEARER_RE,
    (fullMatch, scheme: string, sep: string, rawToken: string) => {
      const { core, trailing } = splitTrailingPunctuation(rawToken);
      if (isStandaloneBearerProse(core)) {
        return fullMatch;
      }
      redactedCount += 1;
      return `${scheme}${sep}[REDACTED]${trailing}`;
    },
  );

  // 6. Redact standalone Paymos API/payout/widget/webhook key tokens on strict [^A-Za-z0-9] left boundaries.
  output = output.replace(
    STANDALONE_KEY_RE,
    (_full, lead: string, token: string) => {
      redactedCount += 1;
      return `${lead}${replacementForKey(token)}`;
    },
  );

  return {
    text: output,
    redactedCount,
    changed: output !== inputText,
  };
}

export function containsPaymosSecret(text: string): boolean {
  if (typeof text !== "string" || text.length === 0) {
    return false;
  }
  return redactPaymosSecrets(text).changed;
}
