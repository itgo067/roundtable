// Outbound network rules of the browser service (docs/browser-agent.md).
//
// A plain-JS copy of packages/sdk/src/network-guard.ts (the API's SSRF guard),
// kept dependency-free so the service image needs nothing from the monorepo.
// apps/api/src/lib/browser/net-guard-parity.test.ts runs both over the same
// table of addresses, so the two copies cannot drift apart silently.

function parseIpv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p >= 0 && p <= 255) ? parts : null;
}

/** Expands an IPv6 literal to 8 hextets; null when it is not valid IPv6. */
function parseIpv6(input) {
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
    host = `${host.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${(
      (v4[2] << 8) |
      v4[3]
    ).toString(16)}`;
  }

  const halves = host.split('::');
  if (halves.length > 2) return null;
  const toHextets = (s) => {
    if (s === '') return [];
    const out = [];
    for (const piece of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(piece)) return null;
      out.push(parseInt(piece, 16));
    }
    return out;
  };
  const head = toHextets(halves[0]);
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = toHextets(halves[1]);
  if (!rest) return null;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null;
  return [...head, ...new Array(missing).fill(0), ...rest];
}

function inV4(ip, base, bits) {
  const toInt = (p) => ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (toInt(ip) & mask) === (toInt(base) & mask);
}

/** Non-public IPv4 ranges (RFC 6890 special-purpose + multicast/reserved). */
const BLOCKED_V4 = [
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

function isBlockedV4(ip) {
  return BLOCKED_V4.some(([base, bits]) => inV4(ip, base, bits));
}

function isBlockedV6(h) {
  const embeddedV4 = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  const zeroPrefix = (n) => h.slice(0, n).every((x) => x === 0);

  // :: (unspecified) and ::1 (loopback)
  if (zeroPrefix(7) && (h[7] === 0 || h[7] === 1)) return true;
  // IPv4-mapped ::ffff:a.b.c.d → judge the embedded IPv4
  if (zeroPrefix(5) && h[5] === 0xffff) return isBlockedV4(embeddedV4(h[6], h[7]));
  // IPv4-compatible ::a.b.c.d (deprecated) → judge the embedded IPv4
  if (zeroPrefix(6)) return isBlockedV4(embeddedV4(h[6], h[7]));
  // NAT64 64:ff9b::/96 → judge the embedded IPv4
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) {
    return isBlockedV4(embeddedV4(h[6], h[7]));
  }
  // 6to4 2002::/16 → embedded IPv4 in hextets 1–2
  if (h[0] === 0x2002) return isBlockedV4(embeddedV4(h[1], h[2]));
  const first = h[0];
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
export function isBlockedIp(ip) {
  let host = ip.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const v4 = parseIpv4(host);
  if (v4) return isBlockedV4(v4);
  const v6 = parseIpv6(host);
  if (v6) return isBlockedV6(v6);
  return true;
}

/** True when `host` is an IPv4 or IPv6 literal (brackets allowed). */
export function isIpLiteral(host) {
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
export function isBlockedHostname(hostname) {
  let host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host) return true;
  if (isIpLiteral(host)) return isBlockedIp(host);
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (!host.includes('.')) return true; // single-label names resolve on the LAN
  return BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** Ports the cloud browser may connect to (the web's own). */
export const ALLOWED_PORTS = new Set([80, 443]);

/**
 * Name-level check of a URL the browser is asked to open or a page asks to
 * load: http(s) only, no embedded credentials, ports 80 / 443, and no
 * internal hostname or non-public IP literal. DNS answers are judged later,
 * by the egress proxy, on the very address it dials.
 */
export function checkBrowserUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    return { ok: false, reason: 'unsupported_protocol' };
  if (url.username || url.password) return { ok: false, reason: 'credentials_in_url' };
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!ALLOWED_PORTS.has(port)) return { ok: false, reason: 'port_not_allowed' };
  if (isBlockedHostname(url.hostname)) return { ok: false, reason: 'private_network' };
  return { ok: true, url };
}
