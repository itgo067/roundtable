import { describe, it, expect } from 'vitest';
import { checkOutboundUrl, isBlockedHostname, isBlockedIp, isIpLiteral } from './network-guard';

describe('isBlockedIp', () => {
  it('allows public unicast addresses', () => {
    for (const ip of [
      '8.8.8.8',
      '1.1.1.1',
      '93.184.216.34',
      '2606:4700:4700::1111',
      '[2001:4860:4860::8888]',
    ]) {
      expect(isBlockedIp(ip), ip).toBe(false);
    }
  });

  it('blocks private, loopback, link-local, metadata, CGNAT and reserved IPv4', () => {
    for (const ip of [
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '127.0.0.1',
      '127.8.8.8',
      '169.254.169.254',
      '0.0.0.0',
      '100.64.0.1',
      '224.0.0.1',
      '255.255.255.255',
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
    expect(isBlockedIp('172.32.0.1')).toBe(false);
  });

  it('blocks loopback, unique-local, link-local and multicast IPv6', () => {
    for (const ip of [
      '::1',
      '::',
      'fe80::1',
      'fe80::1%eth0',
      'fd00::1',
      'fc12::1',
      'ff02::1',
      '2001:db8::1',
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
  });

  it('judges IPv4 embedded in IPv6 (mapped, compatible, NAT64, 6to4)', () => {
    expect(isBlockedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIp('::ffff:a9fe:a9fe')).toBe(true); // 169.254.169.254
    expect(isBlockedIp('::ffff:7f00:1')).toBe(true);
    expect(isBlockedIp('::10.0.0.1')).toBe(true);
    expect(isBlockedIp('64:ff9b::a9fe:a9fe')).toBe(true);
    expect(isBlockedIp('2002:c0a8:0101::1')).toBe(true); // 192.168.1.1
    expect(isBlockedIp('::ffff:8.8.8.8')).toBe(false);
  });

  it('fails closed on garbage', () => {
    expect(isBlockedIp('not-an-ip')).toBe(true);
    expect(isBlockedIp('1.2.3.256')).toBe(true);
    expect(isBlockedIp('1:2:3')).toBe(true);
  });
});

describe('isBlockedHostname', () => {
  it('rejects internal names and allows public ones', () => {
    for (const h of [
      'localhost',
      'api.localhost',
      'metadata.google.internal',
      'printer.local',
      'intranet',
      'foo.internal',
    ]) {
      expect(isBlockedHostname(h), h).toBe(true);
    }
    expect(isBlockedHostname('mcp.example.com')).toBe(false);
    expect(isBlockedHostname('[::1]')).toBe(true);
    expect(isIpLiteral('[::1]')).toBe(true);
    expect(isIpLiteral('example.com')).toBe(false);
  });
});

describe('checkOutboundUrl', () => {
  it('accepts public https URLs', () => {
    expect(checkOutboundUrl('https://mcp.example.com/mcp').ok).toBe(true);
  });

  it('rejects private targets, http, credentials and bad protocols by default', () => {
    expect(checkOutboundUrl('https://127.0.0.1/mcp')).toEqual({
      ok: false,
      reason: 'private_network',
    });
    expect(checkOutboundUrl('https://2130706433/')).toEqual({
      ok: false,
      reason: 'private_network',
    });
    expect(checkOutboundUrl('https://[::ffff:169.254.169.254]/')).toEqual({
      ok: false,
      reason: 'private_network',
    });
    expect(checkOutboundUrl('http://mcp.example.com/')).toEqual({
      ok: false,
      reason: 'https_required',
    });
    expect(checkOutboundUrl('https://u:p@mcp.example.com/')).toEqual({
      ok: false,
      reason: 'credentials_in_url',
    });
    expect(checkOutboundUrl('file:///etc/passwd')).toEqual({
      ok: false,
      reason: 'unsupported_protocol',
    });
    expect(checkOutboundUrl('nope')).toEqual({ ok: false, reason: 'invalid_url' });
  });

  it('allows private and http targets when allowPrivate is set', () => {
    expect(checkOutboundUrl('http://192.168.1.10:8080/mcp', { allowPrivate: true }).ok).toBe(true);
  });
});
