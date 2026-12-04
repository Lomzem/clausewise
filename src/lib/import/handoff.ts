import type { Source } from '#lib/document.js';

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const sourceFromHash = (hash: string): Source | undefined => {
  const [key, value] = hash.replace(/^#/, '').split(/=(.*)/s);
  if (value === undefined) return undefined;
  if (key === 'url') return { kind: 'link', url: decode(value) };
  if (key === 'text') return { kind: 'text', text: decode(value) };
  return undefined;
};
