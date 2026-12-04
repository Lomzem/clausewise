import type { Source } from '#lib/document.js';
import { parseLink } from './link';

const WEB_ADDRESS = /^https?:\/\/\S+$/i;

export const pastedSource = (pasted: string): Source | undefined => {
  const trimmed = pasted.trim();
  if (trimmed === '') return undefined;
  return WEB_ADDRESS.test(trimmed) && parseLink(trimmed) !== undefined
    ? { kind: 'link', url: trimmed }
    : { kind: 'text', text: pasted };
};
