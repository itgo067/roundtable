// ─── Outbound network guard (SSRF) ─────────────────────────────────────────
// Pure (no Node APIs) so it can be shared by the API and, if ever needed, the
// web app. The API layers DNS resolution on top of it (apps/api/src/lib/mcp/
// guarded-fetch.ts): every address a hostname resolves to goes through
// `isBlockedIp` at connect time, which also defeats DNS rebinding.
//
// Stricter than the provider `baseURL` check in ./schemas.ts: loopback is
// blocked too, because user-supplied MCP servers run on the shared API host.

function parseIpv4(host: string): number[] | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p >= 0 && p <= 255) ? parts : null;
}

/** Expands an IPv6 literal to 8 hextets; null when it is not valid IPv6. */
function parseIpv6(input: string): number[] | null {
  let host = input;
  const zone = host.indexOf('%');
  if (zone !== -1) host = host.slice(0, zone);
  if (!host.includes(':')) return null;

  // Embedded dotted IPv4 tail (e.g. ::ffff:10.0.0.1) → two hextets.
  const lastColon = host.lastIndexOf(':');
  const tail = host.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    host = `${host.slice(0, lastColon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${(
      (v4[2]! << 8) |
      v4[3]!
    ).toString(16)}`;
  }

  const halves = host.split('::');
  if (halves.length > 2) return null;
  const toHextets = (s: string): number[] | null => {
    if (s === '') return [];
    const out: number[] = [];
    for (const piece of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(piece)) return null;
      out.push(parseInt(piece, 16));
    }
    return out;
  };
  const head = toHextets(halves[0]!);
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = toHextets(halves[1]!);
  if (!rest) return null;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

function inV4(ip: number[], base: [number, number, number, number], bits: number): boolean {
  const toInt = (p: number[]) => ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (toInt(ip) & mask) === (toInt(base) & mask);
}

/** Non-public IPv4 ranges (RFC 6890 special-purpose + multicast/reserved). */
const BLOCKED_V4: Array<[[number, number, number, number], number]> = [
  [[0, 0, 0, 0], 8], // "this" network (0.0.0.0 reaches localhost)
  [[10, 0, 0, 0], 8], // private
  [[100, 64, 0, 0], 10], // carrier-grade NAT
  [[127, 0, 0, 0], 8], // loopback
  [[169, 254, 0, 0], 16], // link-local + cloud metadata (169.254.169.254)
  [[172, 16, 0, 0], 12], // private
  [[192, 0, 0, 0], 24], // IETF protocol assignments
  [[192, 0, 2, 0], 24], // TEST-NET-1
  [[192, 88, 99, 0], 24], // 6to4 relay anycast
  [[192, 168, 0, 0], 16], // private
  [[198, 18, 0, 0], 15], // benchmarking
  [[198, 51, 100, 0], 24], // TEST-NET-2
  [[203, 0, 113, 0], 24], // TEST-NET-3
  [[224, 0, 0, 0], 4], // multicast
  [[240, 0, 0, 0], 4], // reserved + broadcast
];

function isBlockedV4(ip: number[]): boolean {
  return BLOCKED_V4.some(([base, bits]) => inV4(ip, base, bits));
}

function isBlockedV6(h: number[]): boolean {
  const embeddedV4 = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  const zeroPrefix = (n: number) => h.slice(0, n).every((x) => x === 0);

  // :: (unspecified) and ::1 (loopback)
  if (zeroPrefix(7) && (h[7] === 0 || h[7] === 1)) return true;
  // IPv4-mapped ::ffff:a.b.c.d → judge the embedded IPv4
  if (zeroPrefix(5) && h[5] === 0xffff) return isBlockedV4(embeddedV4(h[6]!, h[7]!));
  // IPv4-compatible ::a.b.c.d (deprecated) → judge the embedded IPv4
  if (zeroPrefix(6)) return isBlockedV4(embeddedV4(h[6]!, h[7]!));
  // NAT64 64:ff9b::/96 → judge the embedded IPv4
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) {
    return isBlockedV4(embeddedV4(h[6]!, h[7]!));
  }
  // 6to4 2002::/16 → embedded IPv4 in hextets 1–2
  if (h[0] === 0x2002) return isBlockedV4(embeddedV4(h[1]!, h[2]!));
  const first = h[0]!;
  if ((first & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((first & 0xffc0) === 0xfec0) return true; // site-local fec0::/10
  if ((first & 0xff00) === 0xff00) return true; // multicast ff00::/8
  if (first === 0x2001 && h[1] === 0x0db8) return true; // documentation
  if (first === 0x2001 && h[1] === 0) return true; // Teredo 2001::/32
  if (first === 0x0100 && h.slice(1, 4).every((x) => x === 0)) return true; // discard 100::/64
  return false;
}

/**
 * True when `ip` is NOT a public unicast address: private, loopback,
 * link-local, cloud metadata, CGNAT, multicast, reserved, or an IPv6 form that
 * embeds one of those (IPv4-mapped, IPv4-compatible, NAT64, 6to4). Anything
 * that does not parse as an IP literal is reported as blocked (fail closed).
 */
export function isBlockedIp(ip: string): boolean {
  let host = ip.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const v4 = parseIpv4(host);
  if (v4) return isBlockedV4(v4);
  const v6 = parseIpv6(host);
  if (v6) return isBlockedV6(v6);
  return true;
}

/** True when `host` is an IPv4 or IPv6 literal (brackets allowed). */
export function isIpLiteral(host: string): boolean {
  let h = host.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  return parseIpv4(h) !== null || parseIpv6(h) !== null;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'instance-data.ec2.internal',
]);
const BLOCKED_SUFFIXES = ['.localhost', '.internal', '.local', '.localdomain', '.home.arpa'];

/**
 * Name-level check before any DNS lookup: IP literals go through
 * `isBlockedIp`; well-known internal names (localhost, metadata, `.internal`,
 * `.local`…) are rejected outright.
 */
export function isBlockedHostname(hostname: string): boolean {
  let host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host) return true;
  if (isIpLiteral(host)) return isBlockedIp(host);
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (!host.includes('.')) return true; // single-label names resolve on the LAN
  return BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export type OutboundUrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/**
 * Validates a user-supplied outbound URL (MCP server endpoint). Requires
 * http(s) and no embedded credentials; with `allowPrivate` false (the
 * default) also rejects internal hostnames and non-public IP literals. HTTP
 * is only accepted together with `allowPrivate` (self-hosted LAN servers).
 */
export function checkOutboundUrl(
  raw: string,
  { allowPrivate = false }: { allowPrivate?: boolean } = {}
): OutboundUrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, reason: 'unsupported_protocol' };
  }
  if (url.protocol === 'http:' && !allowPrivate) return { ok: false, reason: 'https_required' };
  if (url.username || url.password) return { ok: false, reason: 'credentials_in_url' };
  if (!allowPrivate && isBlockedHostname(url.hostname)) {
    return { ok: false, reason: 'private_network' };
  }
  return { ok: true, url };
}
