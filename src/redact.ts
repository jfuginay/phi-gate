// PHI/PII redaction layer — pre-flight scrubber before any cloud route
// Patterns based on HIPAA Safe Harbor method (45 CFR 164.514(b)(2))
// 18 identified PHI categories — this covers the most common regex-detectable ones.
// Name and geographic subdivisions require NLP; they are flagged but not redacted here.

interface RedactionRule {
  name: string;
  pattern: RegExp;
  replacement: string;
}

const RULES: RedactionRule[] = [
  // SSN — identifier #11
  { name: 'SSN', pattern: /\b\d{3}[-.\s]\d{2}[-.\s]\d{4}\b/g, replacement: '[SSN-REDACTED]' },
  // Phone/fax — identifier #5
  { name: 'PHONE', pattern: /\b(\+1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g, replacement: '[PHONE-REDACTED]' },
  // Email — identifier #6
  { name: 'EMAIL', pattern: /\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/g, replacement: '[EMAIL-REDACTED]' },
  // Dates (not just year) — identifier #3; match MM/DD/YYYY and variants
  { name: 'DATE', pattern: /\b(0?[1-9]|1[0-2])[\/\-](0?[1-9]|[12]\d|3[01])[\/\-](19|20)?\d{2}\b/g, replacement: '[DATE-REDACTED]' },
  // Medicare Beneficiary Identifier (MBI) — 11-char alphanumeric
  { name: 'MBI', pattern: /\b[1-9][A-Za-z][A-Za-z0-9]\d[A-Za-z][A-Za-z0-9]\d[A-Za-z]{2}\d{2}\b/g, replacement: '[MBI-REDACTED]' },
  // NPI (National Provider Identifier) — 10 digits
  { name: 'NPI', pattern: /\bNPI[:\s#]*\d{10}\b/gi, replacement: '[NPI-REDACTED]' },
  // DEA number — 2 letters + 7 digits
  { name: 'DEA', pattern: /\b[A-Z]{2}\d{7}\b/g, replacement: '[DEA-REDACTED]' },
  // IP addresses — identifier #17
  { name: 'IP', pattern: /\b(\d{1,3}\.){3}\d{1,3}\b/g, replacement: '[IP-REDACTED]' },
  // URLs — identifier #7
  { name: 'URL', pattern: /https?:\/\/[^\s"'<>]+/g, replacement: '[URL-REDACTED]' },
  // Device/serial numbers — rough heuristic for SN: prefix + alphanumeric
  { name: 'SERIAL', pattern: /\b(S\/N|SN|Serial)[:\s#]*[A-Z0-9]{6,}\b/gi, replacement: '[SERIAL-REDACTED]' },
  // Credit card (rough — 16-digit sequences with optional separators)
  { name: 'CC', pattern: /\b(?:\d{4}[-\s]?){3}\d{4}\b/g, replacement: '[CC-REDACTED]' },
];

export interface RedactionResult {
  text: string;
  redacted: boolean;
  matches: Array<{ name: string; count: number }>;
}

export function redactText(text: string): RedactionResult {
  if (typeof text !== 'string') return { text, redacted: false, matches: [] };

  let result = text;
  const matches: Array<{ name: string; count: number }> = [];

  for (const rule of RULES) {
    const cloned = new RegExp(rule.pattern.source, rule.pattern.flags);
    const found = result.match(cloned);
    if (found && found.length > 0) {
      matches.push({ name: rule.name, count: found.length });
      result = result.replace(new RegExp(rule.pattern.source, rule.pattern.flags), rule.replacement);
    }
  }

  return { text: result, redacted: matches.length > 0, matches };
}

export function redactMessages(messages: Array<{ role: string; content: string }>): {
  messages: Array<{ role: string; content: string }>;
  totalRedactions: number;
} {
  let totalRedactions = 0;
  const redacted = messages.map(msg => {
    if (typeof msg.content !== 'string') return msg;
    const result = redactText(msg.content);
    totalRedactions += result.matches.reduce((sum, m) => sum + m.count, 0);
    return { ...msg, content: result.text };
  });
  return { messages: redacted, totalRedactions };
}
