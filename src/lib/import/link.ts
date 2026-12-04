const SCHEME = /^[a-z][a-z\d+.-]*:(?!\d)/i;
const WEB_PROTOCOLS = new Set(['http:', 'https:']);

export const parseLink = (input: string): URL | undefined => {
  const trimmed = input.trim();
  const url = URL.parse(SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`);
  if (url === null || !WEB_PROTOCOLS.has(url.protocol)) return undefined;
  return url.hostname.includes('.') ||
    url.hostname.startsWith('[') ||
    url.hostname === 'localhost'
    ? url
    : undefined;
};
