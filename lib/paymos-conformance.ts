import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Zero-dependency Paymos API request signing and webhook signature verification
 * reference implementation pinned against `tests/fixtures/contract.json`.
 *
 * Kept outside `source/PaymosCheckout.popclipext/` so the published PopClip
 * bundle stays minimal and strictly offline without Node-only imports.
 */

export const PAYMOS_API_BASE_URL = "https://api.paymos.io";
export const PAYMOS_TIMESTAMP_HEADER = "X-Request-Timestamp";
export const PAYMOS_WEBHOOK_SIGNATURE_HEADER = "X-Webhook-Signature";
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;
export const MAX_WEBHOOK_TOLERANCE_SECONDS = 86_400;
export const MAX_WEBHOOK_SIGNATURES = 16;
export const MAX_WEBHOOK_HEADER_BYTES = 4_096;
export const MAX_WEBHOOK_BODY_BYTES = 1_048_576;
export const MIN_UNIX_TIMESTAMP = 1;
export const MAX_UNIX_TIMESTAMP = 999_999_999_999;

const MAX_PERCENT_DECODE_PASSES = 6;
const POSITIVE_UNIX_TS_RE = /^[1-9]\d{0,11}$/;
const STRICT_HTTP_METHOD_RE = /^[A-Z]+$/;
const STRICT_LOWER_HEX64_RE = /^[0-9a-f]{64}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const RFC3986_DISALLOWED_RAW_RE = /[\u0000-\u0020\u007f-\u009f\u2028\u2029#\\{}[\]|^<>"'`]/;
const ANCHORED_SECRET_PREFIX_RE =
  /(?:^|[^A-Za-z0-9])(?:(?:sk|pk|rk|rs)_(?:live|test)_|whsec_|wgt_)/i;
const CONTIGUOUS_PCT_RUN_RE = /(?:%[0-9A-Fa-f]{2})+/g;
const ANY_PCT_SEQ_RE = /%[0-9A-Fa-f]{2}/;

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });

export interface SignRequestInput {
  apiKey: string;
  apiSecret: string;
  timestamp: string | number;
  method: string;
  path: string;
  query?: string;
  body?: string | Uint8Array;
}

export interface SignedRequestResult {
  timestamp: string;
  bodyHash: string;
  canonicalString: string;
  signature: string;
  authorization: string;
  headers: {
    Authorization: string;
    "X-Request-Timestamp": string;
  };
}

export interface ParsedWebhookHeader {
  timestamp: number;
  signatures: string[];
}

export interface VerifyWebhookInput {
  secret: string;
  previousSecret?: string;
  header: string;
  rawBody: string | Uint8Array;
  nowSeconds?: number;
  toleranceSeconds?: number;
}

export type WebhookVerificationFailureReason =
  | "empty_secret"
  | "invalid_secret"
  | "invalid_tolerance"
  | "invalid_now"
  | "invalid_body"
  | "malformed_header"
  | "timestamp_skew"
  | "signature_mismatch";

export type WebhookVerificationResult =
  | {
      valid: true;
      timestamp: number;
      matchedSignature: string;
      matchedIndex: number;
      matchedSecret: "primary" | "previous";
    }
  | {
      valid: false;
      reason: WebhookVerificationFailureReason;
    };

function hasUnpairedSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= value.length) {
        return true;
      }
      const next = value.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function isValidUtf8Bytes(bytes: Uint8Array): boolean {
  try {
    utf8FatalDecoder.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function validateUnixTimestamp(timestamp: string | number): string {
  if (typeof timestamp === "number") {
    if (
      !Number.isSafeInteger(timestamp) ||
      timestamp < MIN_UNIX_TIMESTAMP ||
      timestamp > MAX_UNIX_TIMESTAMP
    ) {
      throw new TypeError(
        "timestamp must be a positive integer Unix timestamp in range 1..999999999999.",
      );
    }
    return String(timestamp);
  }
  if (typeof timestamp === "string" && POSITIVE_UNIX_TS_RE.test(timestamp)) {
    return timestamp;
  }
  throw new TypeError(
    "timestamp must be a positive integer Unix timestamp without leading zeros (1..999999999999).",
  );
}

function validateHttpMethod(method: string): string {
  if (typeof method !== "string" || !STRICT_HTTP_METHOD_RE.test(method)) {
    throw new TypeError("method must be a strict uppercase HTTP verb ([A-Z]+).");
  }
  return method;
}

function validateCredentialString(
  value: string,
  fieldName: string,
  disallowSpacesAndColon: boolean,
): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    CONTROL_CHAR_RE.test(value) ||
    hasUnpairedSurrogate(value)
  ) {
    throw new TypeError(
      `${fieldName} must be a non-empty valid UTF-8 string without control characters.`,
    );
  }
  if (disallowSpacesAndColon && /[\s:]/.test(value)) {
    throw new TypeError(`${fieldName} must not contain whitespace or ':'.`);
  }
  return value;
}

/**
 * Decodes contiguous `%XX` runs one pass at a time with strict fatal UTF-8
 * validation on every run, leaving unrelated literal `%` characters intact
 * so they never cause early abort before later `%XX` sequences are decoded.
 */
function decodePercentRunsOnce(input: string): string {
  return input.replace(CONTIGUOUS_PCT_RUN_RE, (run) => {
    const byteCount = run.length / 3;
    const bytes = new Uint8Array(byteCount);
    for (let i = 0; i < byteCount; i += 1) {
      bytes[i] = Number.parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16);
    }
    try {
      return utf8FatalDecoder.decode(bytes);
    } catch {
      throw new TypeError("Invalid UTF-8 byte sequence in percent-encoded input.");
    }
  });
}

function assertNoDisallowedDecodedContent(
  text: string,
  context: "path" | "query",
  activeSecret?: string,
): void {
  if (CONTROL_CHAR_RE.test(text) || hasUnpairedSurrogate(text)) {
    throw new TypeError(`${context} contains control characters or unpaired surrogates.`);
  }
  if (ANCHORED_SECRET_PREFIX_RE.test(text)) {
    throw new TypeError(`${context} must not contain Paymos credential prefixes.`);
  }
  if (activeSecret && activeSecret.length > 0 && text.includes(activeSecret)) {
    throw new TypeError(`${context} must not contain the active API secret.`);
  }
  if (context === "path") {
    if (
      text === "." ||
      /(?:^|\/)\.(?:\/|$)/.test(text) ||
      text.includes("..") ||
      text.includes("\\") ||
      text.includes("#")
    ) {
      throw new TypeError("path must not contain traversal segments, '#', or backslashes.");
    }
  }
}

/**
 * Validates and multi-pass decodes a single path or query segment up to
 * `MAX_PERCENT_DECODE_PASSES` (6) passes, rejecting invalid UTF-8 `%XX`,
 * percent-encoded controls, over-encoding (> 6 passes), traversal (in path),
 * anchored secret prefixes, and active API secrets.
 */
function validateEncodedSegment(
  segment: string,
  context: "path" | "query",
  activeSecret?: string,
): string {
  assertNoDisallowedDecodedContent(segment, context, activeSecret);

  let current = segment;
  for (let pass = 0; pass < MAX_PERCENT_DECODE_PASSES; pass += 1) {
    if (!ANY_PCT_SEQ_RE.test(current)) {
      return current;
    }
    const next = decodePercentRunsOnce(current);
    assertNoDisallowedDecodedContent(next, context, activeSecret);
    if (next === current) {
      return current;
    }
    current = next;
  }

  // If another decode pass would still transform `%XX`, reject over-encoding (> 6 passes).
  if (ANY_PCT_SEQ_RE.test(current)) {
    const probe = decodePercentRunsOnce(current);
    assertNoDisallowedDecodedContent(probe, context, activeSecret);
    if (probe !== current) {
      throw new TypeError(`${context} exceeds maximum percent-encoding depth (${MAX_PERCENT_DECODE_PASSES}).`);
    }
  }

  return current;
}

function validateRequestPath(pathValue: string, activeSecret?: string): string {
  if (typeof pathValue !== "string" || !pathValue.startsWith("/")) {
    throw new TypeError("path must be a string starting with '/'.");
  }
  if (
    RFC3986_DISALLOWED_RAW_RE.test(pathValue) ||
    pathValue.includes("?") ||
    hasUnpairedSurrogate(pathValue)
  ) {
    throw new TypeError("path contains disallowed characters or query delimiter '?'.");
  }
  if (ANCHORED_SECRET_PREFIX_RE.test(pathValue)) {
    throw new TypeError("path must not contain Paymos credential prefixes.");
  }
  if (activeSecret && activeSecret.length > 0 && pathValue.includes(activeSecret)) {
    throw new TypeError("path must not contain the active API secret.");
  }

  const rawSegments = pathValue.slice(1).split("/");
  const decodedSegments: string[] = [];
  for (const segment of rawSegments) {
    decodedSegments.push(validateEncodedSegment(segment, "path", activeSecret));
  }

  const decodedFull = `/${decodedSegments.join("/")}`;
  assertNoDisallowedDecodedContent(decodedFull, "path", activeSecret);
  return pathValue;
}

function validateRequestQuery(queryValue: string, activeSecret?: string): string {
  if (typeof queryValue !== "string") {
    throw new TypeError("query must be a string.");
  }
  if (queryValue === "") {
    return "";
  }
  if (!queryValue.startsWith("?")) {
    throw new TypeError("non-empty query must start with '?'.");
  }
  if (queryValue === "?") {
    throw new TypeError("query must not be a lone '?'.");
  }

  const rawBody = queryValue.slice(1);
  if (
    rawBody.includes("?") ||
    RFC3986_DISALLOWED_RAW_RE.test(rawBody) ||
    hasUnpairedSurrogate(rawBody)
  ) {
    throw new TypeError("query contains disallowed characters or duplicate '?'.");
  }
  if (ANCHORED_SECRET_PREFIX_RE.test(rawBody)) {
    throw new TypeError("query must not contain Paymos credential prefixes.");
  }
  if (activeSecret && activeSecret.length > 0 && rawBody.includes(activeSecret)) {
    throw new TypeError("query must not contain the active API secret.");
  }

  const rawPairs = rawBody.split("&");
  const decodedPairs: string[] = [];
  for (const pair of rawPairs) {
    if (pair.length === 0) {
      throw new TypeError("query must not contain empty '&' segments.");
    }
    const eqIndex = pair.indexOf("=");
    if (eqIndex === 0) {
      throw new TypeError("query parameter key must not be empty.");
    }
    if (eqIndex === -1) {
      decodedPairs.push(validateEncodedSegment(pair, "query", activeSecret));
    } else {
      const decodedKey = validateEncodedSegment(pair.slice(0, eqIndex), "query", activeSecret);
      const decodedVal = validateEncodedSegment(pair.slice(eqIndex + 1), "query", activeSecret);
      const decodedPair = `${decodedKey}=${decodedVal}`;
      assertNoDisallowedDecodedContent(decodedPair, "query", activeSecret);
      decodedPairs.push(decodedPair);
    }
  }
  assertNoDisallowedDecodedContent(decodedPairs.join("&"), "query", activeSecret);

  return queryValue;
}

export function rfc3986Encode(value: string): string {
  if (typeof value !== "string" || hasUnpairedSurrogate(value)) {
    throw new TypeError("rfc3986Encode requires a valid UTF-8 string without unpaired surrogates.");
  }
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function validateQueryScalar(value: string | number, key: string): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Query parameter "${key}" must be a finite number.`);
    }
    return String(value);
  }
  if (typeof value === "string") {
    if (CONTROL_CHAR_RE.test(value) || hasUnpairedSurrogate(value)) {
      throw new TypeError(
        `Query parameter "${key}" must not contain control characters or unpaired surrogates.`,
      );
    }
    return value;
  }
  throw new TypeError(`Query parameter "${key}" must be a string or finite number.`);
}

/**
 * Builds a canonical Paymos query string sorted by key and repeated value,
 * RFC 3986 percent-encoded, with a leading `?` when non-empty.
 * Rejects empty keys, `NaN`/`Infinity`, control characters, unpaired surrogates,
 * and empty arrays fail-closed.
 */
export function buildCanonicalQuery(
  params: Record<
    string,
    string | number | readonly (string | number)[] | null | undefined
  >,
): string {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    throw new TypeError("params must be a plain record object.");
  }

  const pairs: string[] = [];
  for (const key of Object.keys(params).sort()) {
    if (key.length === 0 || CONTROL_CHAR_RE.test(key) || hasUnpairedSurrogate(key)) {
      throw new TypeError(
        "Query parameter key must be a non-empty string without control characters.",
      );
    }
    const raw = params[key];
    if (raw === undefined || raw === null) {
      continue;
    }
    if (Array.isArray(raw)) {
      if (raw.length === 0) {
        throw new TypeError(`Query parameter "${key}" must not be an empty array.`);
      }
      const values = raw.map((item) => validateQueryScalar(item, key)).sort();
      for (const value of values) {
        pairs.push(`${rfc3986Encode(key)}=${rfc3986Encode(value)}`);
      }
    } else {
      const value = validateQueryScalar(raw as string | number, key);
      pairs.push(`${rfc3986Encode(key)}=${rfc3986Encode(value)}`);
    }
  }
  return pairs.length === 0 ? "" : `?${pairs.join("&")}`;
}

/**
 * Computes lowercase hex SHA-256 of the exact UTF-8 request body bytes.
 * Returns the empty string `""` when the body is empty (never `sha256("")`).
 */
export function sha256BodyHash(body: string | Uint8Array = ""): string {
  if (typeof body === "string") {
    if (hasUnpairedSurrogate(body)) {
      throw new TypeError("Request body must not contain unpaired UTF-16 surrogates.");
    }
    if (body.length === 0) {
      return "";
    }
    return createHash("sha256").update(body, "utf8").digest("hex");
  }
  if (body instanceof Uint8Array) {
    if (body.byteLength === 0) {
      return "";
    }
    return createHash("sha256").update(body).digest("hex");
  }
  throw new TypeError("Request body must be a string or Uint8Array.");
}

export function buildCanonicalString(input: {
  timestamp: string | number;
  method: string;
  path: string;
  query?: string;
  body?: string | Uint8Array;
  activeSecret?: string;
}): { bodyHash: string; canonicalString: string } {
  const timestamp = validateUnixTimestamp(input.timestamp);
  const method = validateHttpMethod(input.method);
  const pathValue = validateRequestPath(input.path, input.activeSecret);
  const queryValue = validateRequestQuery(input.query ?? "", input.activeSecret);
  const bodyHash = sha256BodyHash(input.body ?? "");
  const canonicalString = `${timestamp}\n${method}\n${pathValue}\n${queryValue}\n${bodyHash}`;
  return { bodyHash, canonicalString };
}

export function signRequest(input: SignRequestInput): SignedRequestResult {
  const apiKey = validateCredentialString(input.apiKey, "apiKey", true);
  const apiSecret = validateCredentialString(input.apiSecret, "apiSecret", false);
  const timestamp = validateUnixTimestamp(input.timestamp);
  const { bodyHash, canonicalString } = buildCanonicalString({
    timestamp,
    method: input.method,
    path: input.path,
    query: input.query,
    body: input.body,
    activeSecret: apiSecret,
  });
  const signature = createHmac("sha256", apiSecret)
    .update(canonicalString, "utf8")
    .digest("base64");
  const authorization = `HMAC-SHA256 ${apiKey}:${signature}`;

  return {
    timestamp,
    bodyHash,
    canonicalString,
    signature,
    authorization,
    headers: {
      Authorization: authorization,
      "X-Request-Timestamp": timestamp,
    },
  };
}

export function signWebhookPayload(
  secret: string,
  timestamp: number,
  rawBody: string | Uint8Array,
): string {
  validateCredentialString(secret, "secret", false);
  validateUnixTimestamp(timestamp);

  let bodyBytes: Buffer;
  if (typeof rawBody === "string") {
    if (
      rawBody.length > MAX_WEBHOOK_BODY_BYTES ||
      Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BODY_BYTES
    ) {
      throw new TypeError(`Webhook rawBody exceeds ${MAX_WEBHOOK_BODY_BYTES} bytes.`);
    }
    if (hasUnpairedSurrogate(rawBody)) {
      throw new TypeError("Webhook rawBody must not contain unpaired UTF-16 surrogates.");
    }
    bodyBytes = Buffer.from(rawBody, "utf8");
  } else if (rawBody instanceof Uint8Array) {
    if (rawBody.byteLength > MAX_WEBHOOK_BODY_BYTES) {
      throw new TypeError(`Webhook rawBody exceeds ${MAX_WEBHOOK_BODY_BYTES} bytes.`);
    }
    if (!isValidUtf8Bytes(rawBody)) {
      throw new TypeError("Webhook rawBody must be valid UTF-8.");
    }
    bodyBytes = Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
  } else {
    throw new TypeError("Webhook rawBody must be a string or Uint8Array.");
  }

  return createHmac("sha256", secret)
    .update(`${timestamp}.`, "utf8")
    .update(bodyBytes)
    .digest("hex");
}

export function parseWebhookSignatureHeader(
  header: string,
): ParsedWebhookHeader | null {
  if (
    typeof header !== "string" ||
    header.length === 0 ||
    header.length > MAX_WEBHOOK_HEADER_BYTES ||
    Buffer.byteLength(header, "utf8") > MAX_WEBHOOK_HEADER_BYTES ||
    header.trim() === "" ||
    CONTROL_CHAR_RE.test(header) ||
    hasUnpairedSurrogate(header)
  ) {
    return null;
  }

  let timestamp: number | undefined;
  let timestampCount = 0;
  const signatures: string[] = [];

  for (const rawPart of header.split(",")) {
    const part = rawPart.trim();
    if (part.length === 0) {
      return null;
    }
    const eqIndex = part.indexOf("=");
    if (eqIndex < 1) {
      return null;
    }
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (key === "t") {
      if (!POSITIVE_UNIX_TS_RE.test(value)) {
        return null;
      }
      timestamp = Number(value);
      timestampCount += 1;
      if (timestampCount > 1) {
        return null;
      }
    } else if (key === "v1") {
      if (!STRICT_LOWER_HEX64_RE.test(value)) {
        return null;
      }
      signatures.push(value);
      if (signatures.length > MAX_WEBHOOK_SIGNATURES) {
        return null;
      }
    } else {
      return null;
    }
  }

  if (
    timestamp === undefined ||
    timestampCount !== 1 ||
    !Number.isSafeInteger(timestamp) ||
    timestamp < MIN_UNIX_TIMESTAMP ||
    timestamp > MAX_UNIX_TIMESTAMP ||
    signatures.length === 0
  ) {
    return null;
  }

  return { timestamp, signatures };
}

export function verifyWebhookSignature(
  input: VerifyWebhookInput,
): WebhookVerificationResult {
  const toleranceSeconds =
    input.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (typeof input.secret !== "string" || input.secret.trim() === "") {
    return { valid: false, reason: "empty_secret" };
  }
  if (CONTROL_CHAR_RE.test(input.secret) || hasUnpairedSurrogate(input.secret)) {
    return { valid: false, reason: "invalid_secret" };
  }
  if (input.previousSecret !== undefined) {
    if (
      typeof input.previousSecret !== "string" ||
      input.previousSecret.trim() === "" ||
      CONTROL_CHAR_RE.test(input.previousSecret) ||
      hasUnpairedSurrogate(input.previousSecret)
    ) {
      return { valid: false, reason: "invalid_secret" };
    }
  }

  if (
    !Number.isSafeInteger(toleranceSeconds) ||
    toleranceSeconds <= 0 ||
    toleranceSeconds > MAX_WEBHOOK_TOLERANCE_SECONDS
  ) {
    return { valid: false, reason: "invalid_tolerance" };
  }
  if (
    !Number.isSafeInteger(nowSeconds) ||
    nowSeconds < MIN_UNIX_TIMESTAMP ||
    nowSeconds > MAX_UNIX_TIMESTAMP
  ) {
    return { valid: false, reason: "invalid_now" };
  }

  let bodyBytes: Buffer;
  if (typeof input.rawBody === "string") {
    if (
      input.rawBody.length > MAX_WEBHOOK_BODY_BYTES ||
      Buffer.byteLength(input.rawBody, "utf8") > MAX_WEBHOOK_BODY_BYTES ||
      hasUnpairedSurrogate(input.rawBody)
    ) {
      return { valid: false, reason: "invalid_body" };
    }
    bodyBytes = Buffer.from(input.rawBody, "utf8");
  } else if (input.rawBody instanceof Uint8Array) {
    if (
      input.rawBody.byteLength > MAX_WEBHOOK_BODY_BYTES ||
      !isValidUtf8Bytes(input.rawBody)
    ) {
      return { valid: false, reason: "invalid_body" };
    }
    bodyBytes = Buffer.from(
      input.rawBody.buffer,
      input.rawBody.byteOffset,
      input.rawBody.byteLength,
    );
  } else {
    return { valid: false, reason: "invalid_body" };
  }

  const parsed = parseWebhookSignatureHeader(input.header);
  if (!parsed) {
    return { valid: false, reason: "malformed_header" };
  }

  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) {
    return { valid: false, reason: "timestamp_skew" };
  }

  const secrets =
    input.previousSecret !== undefined
      ? [input.secret, input.previousSecret]
      : [input.secret];

  const expectedDigests = secrets.map((sec) =>
    createHmac("sha256", sec)
      .update(`${parsed.timestamp}.`, "utf8")
      .update(bodyBytes)
      .digest(),
  );

  // Evaluate EVERY (secret, v1) pair in constant time with zero early exit.
  let matchedBit = 0;
  let matchedIndex = -1;
  let matchedSignature = "";
  let matchedSecretIndex = -1;

  for (let sIdx = 0; sIdx < expectedDigests.length; sIdx += 1) {
    const expected = expectedDigests[sIdx];
    for (let vIdx = 0; vIdx < parsed.signatures.length; vIdx += 1) {
      const candidateHex = parsed.signatures[vIdx];
      const candidate = Buffer.from(candidateHex, "hex");
      const isEqual =
        candidate.length === expected.length &&
        timingSafeEqual(candidate, expected)
          ? 1
          : 0;
      if (matchedBit === 0 && isEqual === 1) {
        matchedIndex = vIdx;
        matchedSignature = candidateHex;
        matchedSecretIndex = sIdx;
      }
      matchedBit |= isEqual;
    }
  }

  if (matchedBit === 1) {
    return {
      valid: true,
      timestamp: parsed.timestamp,
      matchedSignature,
      matchedIndex,
      matchedSecret: matchedSecretIndex === 0 ? "primary" : "previous",
    };
  }

  return { valid: false, reason: "signature_mismatch" };
}
