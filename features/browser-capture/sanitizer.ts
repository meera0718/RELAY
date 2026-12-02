const MAX_URL_LENGTH = 2048;
const MAX_TITLE_LENGTH = 300;
const MAX_LABEL_LENGTH = 80;
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/g;

const NORMALIZED_SENSITIVE_PARAM_KEYS = new Set([
  "password",
  "passwd",
  "pwd",
  "secret",
  "clientsecret",
  "privatekey",
  "token",
  "accesstoken",
  "idtoken",
  "refreshtoken",
  "authtoken",
  "resettoken",
  "csrftoken",
  "magictoken",
  "invitetoken",
  "verificationtoken",
  "sastoken",
  "apikey",
  "auth",
  "authorization",
  "sessionid",
  "sid",
  "jsessionid",
  "phpsessid",
  "cookie",
  "cookies",
  "code",
  "authorizationcode",
  "codeverifier",
  "state",
  "nonce",
  "otp",
  "verificationcode",
  "recoverycode",
  "passcode",
  "sig",
  "signature",
  "hmac",
  "xamzsignature",
  "xamzsecuritytoken",
  "xamzcredential",
  "xgoogsignature",
  "xgoogcredential",
]);

const JWT_SEGMENT_REGEX =
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const AWS_ACCESS_KEY_REGEX = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/;
const KNOWN_SECRET_PREFIX_REGEX = /\b(?:sk_live_|sk_test_|ghp_|gho_|glpat-|xox[baprs]-)[A-Za-z0-9_-]{8,}\b/;

/**
 * Replaces unpaired UTF-16 surrogates with U+FFFD so downstream UTF-8 encoding
 * and PostgreSQL jsonb serialization remain valid.
 */
export function normalizeValidUnicode(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value[i] + value[i + 1];
        i += 1;
      } else {
        out += "\uFFFD";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += value[i];
    }
  }
  return out;
}

function normalizeParamKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isSensitiveValue(value: string): boolean {
  const candidates = [value.trim(), safeDecodeURIComponent(value.trim())];
  for (const candidate of candidates) {
    JWT_SEGMENT_REGEX.lastIndex = 0;
    if (JWT_SEGMENT_REGEX.test(candidate)) {
      return true;
    }
    if (/^bearer\s+\S+/i.test(candidate)) {
      return true;
    }
    if (AWS_ACCESS_KEY_REGEX.test(candidate) || KNOWN_SECRET_PREFIX_REGEX.test(candidate)) {
      return true;
    }
  }
  return false;
}

export type SanitizedUrlResult =
  | {
      accepted: true;
      url: string;
      redacted: boolean;
    }
  | {
      accepted: false;
      reason: "empty" | "invalid_url" | "unsupported_protocol" | "too_long";
    };

export function sanitizeTabUrl(
  rawUrl: string | undefined,
  depth = 0,
): SanitizedUrlResult {
  if (typeof rawUrl !== "string") {
    return { accepted: false, reason: "empty" };
  }

  const unicodeSafe = normalizeValidUnicode(rawUrl);
  const cleanedInput = unicodeSafe.replace(CONTROL_CHAR_REGEX, "").trim();
  if (!cleanedInput) {
    return { accepted: false, reason: "empty" };
  }

  let parsed: URL;
  try {
    parsed = new URL(cleanedInput);
  } catch {
    return { accepted: false, reason: "invalid_url" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { accepted: false, reason: "unsupported_protocol" };
  }

  let redacted = cleanedInput !== rawUrl.trim();

  if (parsed.username !== "" || parsed.password !== "") {
    parsed.username = "";
    parsed.password = "";
    redacted = true;
  }

  JWT_SEGMENT_REGEX.lastIndex = 0;
  if (JWT_SEGMENT_REGEX.test(parsed.pathname)) {
    parsed.pathname = parsed.pathname.replace(JWT_SEGMENT_REGEX, "[REDACTED]");
    redacted = true;
  }

  const decodedPath = safeDecodeURIComponent(parsed.pathname);
  JWT_SEGMENT_REGEX.lastIndex = 0;
  if (
    JWT_SEGMENT_REGEX.test(decodedPath) ||
    AWS_ACCESS_KEY_REGEX.test(decodedPath) ||
    KNOWN_SECRET_PREFIX_REGEX.test(decodedPath)
  ) {
    parsed.pathname = decodedPath
      .replace(JWT_SEGMENT_REGEX, "[REDACTED]")
      .replace(AWS_ACCESS_KEY_REGEX, "[REDACTED]")
      .replace(KNOWN_SECRET_PREFIX_REGEX, "[REDACTED]")
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    redacted = true;
  }

  const keptParams = new URLSearchParams();
  parsed.searchParams.forEach((value, key) => {
    const decodedKey = safeDecodeURIComponent(key);
    if (
      NORMALIZED_SENSITIVE_PARAM_KEYS.has(normalizeParamKey(key)) ||
      NORMALIZED_SENSITIVE_PARAM_KEYS.has(normalizeParamKey(decodedKey)) ||
      isSensitiveValue(value)
    ) {
      redacted = true;
      return;
    }

    const decodedVal = safeDecodeURIComponent(value).trim();
    const candidateNested = /^https?:\/\//i.test(value.trim())
      ? value.trim()
      : /^https?:\/\//i.test(decodedVal)
        ? decodedVal
        : null;

    if (depth < 2 && candidateNested !== null) {
      const nestedResult = sanitizeTabUrl(candidateNested, depth + 1);
      if (!nestedResult.accepted) {
        redacted = true;
        return;
      }
      if (nestedResult.redacted) {
        redacted = true;
      }
      keptParams.append(key, nestedResult.url);
      return;
    }

    keptParams.append(key, value);
  });

  const rebuiltSearch = keptParams.toString();
  parsed.search = rebuiltSearch ? `?${rebuiltSearch}` : "";

  if (parsed.hash.length > 1) {
    const rawHash = parsed.hash.slice(1);
    const looksParameterized =
      rawHash.includes("=") || rawHash.includes("?") || isSensitiveValue(rawHash);

    let stripHash = isSensitiveValue(rawHash);
    if (!stripHash && looksParameterized) {
      const hashQueryIndex = rawHash.indexOf("?");
      const hashParamSource =
        hashQueryIndex >= 0 ? rawHash.slice(hashQueryIndex + 1) : rawHash;
      const hashParams = new URLSearchParams(hashParamSource);
      hashParams.forEach((value, key) => {
        if (stripHash) {
          return;
        }
        const decodedKey = safeDecodeURIComponent(key);
        if (
          NORMALIZED_SENSITIVE_PARAM_KEYS.has(normalizeParamKey(key)) ||
          NORMALIZED_SENSITIVE_PARAM_KEYS.has(normalizeParamKey(decodedKey)) ||
          isSensitiveValue(value)
        ) {
          stripHash = true;
          return;
        }
        if (depth < 2 && /^https?:\/\//i.test(value.trim())) {
          const nested = sanitizeTabUrl(value.trim(), depth + 1);
          if (!nested.accepted || nested.redacted) {
            stripHash = true;
          }
        }
      });
    }

    if (stripHash) {
      parsed.hash = "";
      redacted = true;
    }
  }

  const finalUrl = parsed.toString();
  if (finalUrl.length > MAX_URL_LENGTH) {
    return { accepted: false, reason: "too_long" };
  }

  return {
    accepted: true,
    url: finalUrl,
    redacted,
  };
}

export function sanitizeTabTitle(rawTitle: string | undefined): string {
  if (typeof rawTitle !== "string") {
    return "Untitled tab";
  }

  const stripped = normalizeValidUnicode(rawTitle)
    .replace(CONTROL_CHAR_REGEX, " ")
    .trim();
  if (!stripped) {
    return "Untitled tab";
  }

  return stripped.length > MAX_TITLE_LENGTH
    ? stripped.slice(0, MAX_TITLE_LENGTH)
    : stripped;
}

export function sanitizeMetadataText(
  rawText: string | undefined,
  maxLength: number = MAX_LABEL_LENGTH,
): string {
  if (typeof rawText !== "string") {
    return "";
  }
  const stripped = normalizeValidUnicode(rawText)
    .replace(CONTROL_CHAR_REGEX, " ")
    .trim();
  return stripped.length > maxLength ? stripped.slice(0, maxLength) : stripped;
}
