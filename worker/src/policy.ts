export type AllowedUrl = URL & { readonly __brand: 'AllowedUrl' };

export type PolicyResult =
  | { readonly ok: true; readonly url: AllowedUrl }
  | { readonly ok: false; readonly reason: string };

const BLOCKED_IPV4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
];

const BLOCKED_IPV6: ReadonlyArray<readonly [string, number]> = [
  ['::', 96],
  ['::ffff:0:0', 96],
  ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8]
];

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

const IPV4_LITERAL = /^\d+\.\d+\.\d+\.\d+$/;

const ipv4ToBigInt = (address: string): bigint =>
  address
    .split('.')
    .reduce((value, octet) => (value << 8n) | BigInt(octet), 0n);

const ipv6ToBigInt = (address: string): bigint => {
  const [head = '', tail] = address.split('::');
  const headGroups = head === '' ? [] : head.split(':');
  const tailGroups = tail === undefined || tail === '' ? [] : tail.split(':');
  const zeros = Array<string>(8 - headGroups.length - tailGroups.length).fill(
    '0'
  );
  const groups = tail === undefined ? headGroups : [...headGroups, ...zeros];
  return [...groups, ...tailGroups].reduce(
    (value, group) => (value << 16n) | BigInt(`0x${group}`),
    0n
  );
};

const inRanges = (
  address: bigint,
  bits: bigint,
  ranges: ReadonlyArray<readonly [string, number]>,
  parse: (base: string) => bigint
) =>
  ranges.some(([base, prefix]) => {
    const shift = bits - BigInt(prefix);
    return address >> shift === parse(base) >> shift;
  });

const withoutTrailingDots = (host: string) => host.replace(/\.+$/, '');

const hostProblem = (rawHost: string, workerHost: string): string | null => {
  const host = withoutTrailingDots(rawHost);
  if (host.startsWith('[')) {
    const address = ipv6ToBigInt(host.slice(1, -1));
    return inRanges(address, 128n, BLOCKED_IPV6, ipv6ToBigInt)
      ? 'The address is private or reserved'
      : null;
  }
  if (IPV4_LITERAL.test(host)) {
    return inRanges(ipv4ToBigInt(host), 32n, BLOCKED_IPV4, ipv4ToBigInt)
      ? 'The address is private or reserved'
      : null;
  }
  if (host === 'localhost' || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    return 'The host is a local name';
  }
  if (!host.includes('.')) return 'The host is not a public domain name';
  if (host === withoutTrailingDots(workerHost)) return 'The host is this proxy';
  return null;
};

export const checkUrl = (
  raw: string | URL,
  workerHost: string
): PolicyResult => {
  const url = URL.parse(raw);
  if (url === null) return { ok: false, reason: 'The URL is not valid' };
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'Only http and https URLs are allowed' };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: 'URLs with credentials are not allowed' };
  }
  if (url.port !== '' && url.port !== '80' && url.port !== '443') {
    return { ok: false, reason: 'Only ports 80 and 443 are allowed' };
  }
  const problem = hostProblem(url.hostname, workerHost);
  if (problem !== null) return { ok: false, reason: problem };
  return { ok: true, url: url as AllowedUrl };
};
