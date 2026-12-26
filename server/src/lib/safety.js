/**
 * Lightweight heuristic safety scanner for outbound message links.
 * Detects IP-literal URLs, credential-bearing URLs, and risky executable links
 * before delivery so providers gain baseline phishing protection out of the box.
 */
const SUSPICIOUS_PATTERNS = [
  /https?:\/\/\d{1,3}(?:\.\d{1,3}){3}(?:[/:]|$)/i, // raw IP links
  /https?:\/\/[^/\s]+:[^/\s]+@/i, // user:pass@phish.tld
  /xn--[a-z0-9-]+/i, // punycode homograph indicator
  /\.(?:exe|scr|bat|cmd|msi|apk)(?:[?#\s]|$)/i, // executable downloads
];

export function scanMessageSafety(text) {
  if (!text) return { safe: true, flags: [] };
  const flags = [];
  const urls = String(text).match(/https?:\/\/[^\s<>'"]+/gi) || [];
  for (const url of urls) {
    for (const pattern of SUSPICIOUS_PATTERNS) {
      if (pattern.test(url)) {
        flags.push({ type: 'suspicious_link', sample: url.slice(0, 120) });
        break;
      }
    }
  }
  return { safe: flags.length === 0, flags };
}
