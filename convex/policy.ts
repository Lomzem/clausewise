export const MAX_COMPRESSED_DOC_BYTES = 25 * 1024 * 1024;
export const MAX_UNCOMPRESSED_DOC_BYTES = 50 * 1024 * 1024;
export const UPLOAD_LEASE_MS = 5 * 60 * 1000;

const DOC_HASH = /^[0-9a-f]{64}$/;

export const parseAllowedEmails = (
  raw: string | undefined
): ReadonlySet<string> | null => {
  if (raw === undefined || raw.trim() === '') return null;
  const allowed = new Set<string>();
  for (const part of raw.split(/[,;]/)) {
    const normalized = part.trim().toLowerCase();
    if (normalized !== '' && normalized.includes('@')) {
      allowed.add(normalized);
    }
  }
  return allowed;
};

export const isEmailAllowed = (
  email: string | null | undefined,
  emailVerified: boolean | null | undefined,
  rawAllowlist: string | undefined
): boolean => {
  const allowed = parseAllowedEmails(rawAllowlist);
  if (allowed === null) return true;
  if (allowed.size === 0) return false;
  if (emailVerified !== true || typeof email !== 'string') return false;
  return allowed.has(email.trim().toLowerCase());
};

export const parseTrustedOrigins = (
  siteUrl: string,
  extra?: string
): string[] => {
  const origins = new Set<string>();
  const add = (candidate: string) => {
    const trimmed = candidate.trim();
    if (trimmed !== '') origins.add(new URL(trimmed).origin);
  };
  add(siteUrl);
  if (extra !== undefined) {
    for (const part of extra.split(',')) add(part);
  }
  return [...origins];
};

export const isValidDocHash = (hash: string): boolean => DOC_HASH.test(hash);

export const areValidDocSizes = (
  jsonBytes: number,
  gzipBytes: number
): boolean =>
  Number.isSafeInteger(jsonBytes) &&
  Number.isSafeInteger(gzipBytes) &&
  jsonBytes > 0 &&
  gzipBytes > 0 &&
  jsonBytes <= MAX_UNCOMPRESSED_DOC_BYTES &&
  gzipBytes <= MAX_COMPRESSED_DOC_BYTES;

export const isValidAnchor = (anchor: {
  readonly index: number;
  readonly offset: number;
}): boolean =>
  Number.isSafeInteger(anchor.index) &&
  anchor.index >= 0 &&
  Number.isSafeInteger(anchor.offset) &&
  anchor.offset >= 0;

export const isValidRead = (read: number): boolean =>
  Number.isFinite(read) && read >= 0 && read <= 1;

export const buildDocR2Key = (
  convexSiteUrl: string,
  userId: string,
  docHash: string
): string => {
  if (!isValidDocHash(docHash)) {
    throw new Error('Invalid document hash.');
  }
  const host = new URL(convexSiteUrl).host.toLowerCase();
  const safeUser = encodeURIComponent(userId);
  return `deployments/${host}/users/${safeUser}/v1/${docHash}.json.gz`;
};
