import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import { BadRequestException } from '@nestjs/common';

export interface SafeCallbackTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

const IPV4_BLOCKED_RANGES: Array<[number, number]> = [
  [0x00000000, 8],
  [0x0a000000, 8],
  [0x64400000, 10],
  [0x7f000000, 8],
  [0xa9fe0000, 16],
  [0xac100000, 12],
  [0xc0000000, 24],
  [0xc0000200, 24],
  [0xc0586300, 24],
  [0xc0a80000, 16],
  [0xc6120000, 15],
  [0xc6336400, 24],
  [0xcb007100, 24],
  [0xe0000000, 4],
  [0xf0000000, 4],
];

function isBlockedIpv4(address: string): boolean {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some((octet) => octet < 0 || octet > 255)) {
    return true;
  }

  const value = octets.reduce((result, octet) => result * 256 + octet, 0);
  return IPV4_BLOCKED_RANGES.some(([range, prefix]) => {
    const mask = (0xffffffff << (32 - prefix)) >>> 0;
    return (value & mask) >>> 0 === range;
  });
}

function parseIpv6(address: string): bigint | null {
  if (address.includes('%')) return null;

  let input = address.toLowerCase();
  const dottedTail = input.match(/(?:^|:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dottedTail) {
    const octets = dottedTail[1].split('.').map(Number);
    if (octets.some((octet) => octet < 0 || octet > 255)) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    input = input.slice(0, -dottedTail[1].length) + `${high}:${low}`;
  }

  const [leftPart, rightPart = ''] = input.split('::');
  const left = leftPart ? leftPart.split(':') : [];
  const right = rightPart ? rightPart.split(':') : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (input.includes('::') && missing < 1)) return null;

  const groups = [
    ...left,
    ...Array(input.includes('::') ? missing : 0).fill('0'),
    ...right,
  ];
  if (
    groups.length !== 8 ||
    groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))
  ) {
    return null;
  }

  return groups.reduce(
    (result, group) => (result << 16n) | BigInt(`0x${group}`),
    0n,
  );
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !isBlockedIpv4(address);
  if (family !== 6) return false;

  const value = parseIpv6(address);
  if (value === null) return false;

  // IPv4-mapped IPv6 addresses inherit the embedded IPv4 address's policy.
  if (value >> 32n === 0xffffn) {
    const ipv4 = Number(value & 0xffffffffn);
    const mappedAddress = [
      (ipv4 >>> 24) & 255,
      (ipv4 >>> 16) & 255,
      (ipv4 >>> 8) & 255,
      ipv4 & 255,
    ].join('.');
    return !isBlockedIpv4(mappedAddress);
  }

  // Only global-unicast IPv6 addresses are eligible; this excludes loopback,
  // unspecified, ULA, link-local, multicast, and other special-use ranges.
  if (value >> 125n !== 1n) return false;
  if (value >> 105n === 0x100080n) return false; // 2001:0000::/23 special-use.
  if (value >> 96n === 0x20010db8n) return false; // Documentation range.
  if (value >> 80n === 0x200100000002n) return false; // Benchmarking range.
  if (value >> 112n === 0x2002n) return false; // 6to4 can embed private IPv4 targets.
  return true;
}

export async function resolveSafeCallbackUrl(
  value: string,
): Promise<SafeCallbackTarget> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException('Webhook URL must be a valid absolute URL');
  }

  const developmentHttp =
    process.env.NODE_ENV === 'development' && url.protocol === 'http:';
  if (
    (url.protocol !== 'https:' && !developmentHttp) ||
    !url.hostname ||
    url.username ||
    url.password
  ) {
    throw new BadRequestException(
      'Webhook URL must use HTTPS and must not contain credentials',
    );
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new BadRequestException('Webhook URL hostname could not be resolved');
  }

  if (
    addresses.length === 0 ||
    addresses.some(({ address }) => !isPublicAddress(address))
  ) {
    throw new BadRequestException(
      'Webhook URL must resolve only to public IP addresses',
    );
  }

  const selected = addresses[0];
  return { url, address: selected.address, family: selected.family as 4 | 6 };
}
