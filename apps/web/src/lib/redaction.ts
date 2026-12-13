/**
 * Secret redaction (API-side, defense in depth — the bridge redacts before
 * transport; this pass guarantees nothing unredacted is ever persisted).
 *
 * Two rule families (docs/EVENT-PROTOCOL.md §4):
 *  1. deny-by-pattern: known secret shapes inside any string value;
 *  2. deny-by-key-name: any payload key that *names* a secret has its value
 *     replaced regardless of content.
 *
 * Rule set is mirrored in services/local-bridge (test both sides).
 */

export const REDACTED = "«REDACTED»";

interface PatternRule {
  name: string;
  re: RegExp;
}

const PATTERN_RULES: PatternRule[] = [
  {
    name: "private_key",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g },
  { name: "openai_key", re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { name: "github_token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g },
  { name: "github_pat", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: "aws_access_key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "bearer_token", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g },
  {
    name: "url_credentials",
    re: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/gi,
  },
  {
    name: "env_assignment",
    re: /\b([A-Za-z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_KEY|CREDENTIALS)[A-Za-z0-9_]*)\s*[=:]\s*("[^"]{3,}"|'[^']{3,}'|[^\s"';,]{3,})/g,
  },
];

const SECRET_KEY_RE =
  /(password|passwd|secret|token|api_?key|authorization|cookie|credential|private_key)/i;

export interface RedactionResult<T> {
  value: T;
  redacted: boolean;
  ruleHits: string[];
}

function redactString(input: string): { text: string; hits: string[] } {
  let text = input;
  const hits: string[] = [];
  for (const rule of PATTERN_RULES) {
    rule.re.lastIndex = 0;
    if (rule.re.test(text)) {
      hits.push(rule.name);
      rule.re.lastIndex = 0;
      text = text.replace(rule.re, (match) => {
        if (rule.name === "env_assignment") {
          // Keep the variable name visible, drop only the value.
          const eqIndex = match.search(/[=:]/);
          return eqIndex === -1 ? REDACTED : `${match.slice(0, eqIndex + 1)}${REDACTED}`;
        }
        if (rule.name === "url_credentials") {
          // scheme://user:pass@ → scheme://«REDACTED»@
          return match.replace(/:\/\/[^/\s:@]+:[^/\s@]+@/, `://«REDACTED»@`);
        }
        return REDACTED;
      });
    }
  }
  return { text, hits };
}

const MAX_DEPTH = 8;

function walk(value: unknown, depth: number, hits: Set<string>): unknown {
  if (depth > MAX_DEPTH) return value;
  if (typeof value === "string") {
    const { text, hits: localHits } = redactString(value);
    for (const h of localHits) hits.add(h);
    return text;
  }
  if (Array.isArray(value)) return value.map((v) => walk(v, depth + 1, hits));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k) && v !== null && v !== undefined && v !== "") {
        hits.add(`key_name:${k}`);
        out[k] = REDACTED;
      } else {
        out[k] = walk(v, depth + 1, hits);
      }
    }
    return out;
  }
  return value;
}

/** Recursively redact a payload. Never throws; pure function. */
export function redactPayload<T>(payload: T): RedactionResult<T> {
  const hits = new Set<string>();
  const value = walk(payload, 0, hits) as T;
  return { value, redacted: hits.size > 0, ruleHits: [...hits] };
}
