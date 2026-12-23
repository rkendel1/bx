/**
 * What never leaves the page it was found in, and never reaches storage. Applied by name (a field called "password") and
 * by form (a value that looks like a token), in the browser before anything is sent and again on the server.
 */
const SENSITIVE_NAME =
  /(^|[^a-z])(pass(word|wd|phrase|code)?|pwd|secret|token|jwt|bearer|api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|auth(orization|entication)?|credentials?|cookie|session(id)?|csrf|xsrf|nonce|otp|totp|mfa|tfa|pin|cvv|cvc|ssn|social[-_ ]?security|card[-_ ]?(number|no)|iban|account[-_ ]?number|routing[-_ ]?number|salt|hash|signature)([^a-z]|$)/i;

/** "apiKey", "user_password", "csrfmiddlewaretoken" → words, so the pattern above sees them. */
const words = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/(token|password|secret|csrf|session)/gi, "_$1_");

export const isSensitiveName = (name: string): boolean => SENSITIVE_NAME.test(words(name));

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

export function looksSecret(value: string): boolean {
  const v = value.trim();
  if (/^eyJ[\w-]{10,}\.[\w-]{10,}\./.test(v)) return true;
  if (/^(bearer|basic)\s+\S{8,}/i.test(v)) return true;
  if (/^(sk|pk|rk|ghp|gho|ghs|xox[abp]|AKIA|AIza|glpat|whsec)[-_]?[A-Za-z0-9_-]{12,}/.test(v)) return true;
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(v)) return true;
  if (/^[A-Fa-f0-9]{40,}$/.test(v)) return true;
  if (/^[A-Za-z0-9+/_-]{40,}={0,2}$/.test(v) && /\d/.test(v) && /[a-z]/.test(v) && /[A-Z]/.test(v)) return true;
  const digits = v.replace(/[ -]/g, "");
  return /^\d{13,19}$/.test(digits) && luhn(digits);
}

export const REDACTED = "[redacted]";

/** A copy of `value` with every sensitive value replaced, bounded in depth, breadth and length. */
export function redact(value: unknown, limits: { depth?: number; items?: number; text?: number } = {}): unknown {
  const { depth = 8, items = 500, text = 4000 } = limits;
  const visit = (v: unknown, level: number): unknown => {
    if (typeof v === "string") return looksSecret(v) ? REDACTED : v.length > text ? `${v.slice(0, text)}…` : v;
    if (v === null || typeof v !== "object") return v;
    if (level >= depth) return "[too deep]";
    if (Array.isArray(v)) return v.slice(0, items).map((x) => visit(x, level + 1));
    return Object.fromEntries(
      Object.entries(v).filter(([k]) => !["__proto__", "constructor", "prototype"].includes(k)).slice(0, 200)
        .map(([k, x]) => [k, isSensitiveName(k) && x !== null && typeof x !== "boolean" ? REDACTED : visit(x, level + 1)]),
    );
  };
  return visit(value, 0);
}

/** One line of text from a page: no control characters, no invisible direction or tag characters, bounded. */
export function clip(text: unknown, max = 120): string {
  const one = String(text ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu, " ").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}
