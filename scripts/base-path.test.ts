import { describe, expect, it } from 'bun:test';
import { parseBasePath } from './base-path.ts';

describe('parseBasePath', () => {
  it('serves from the root when BASE_PATH is unset or empty', () => {
    expect(parseBasePath(undefined)).toBe('');
    expect(parseBasePath('')).toBe('');
  });

  it('keeps a GitHub Pages project path', () => {
    expect(parseBasePath('/clausewise')).toBe('/clausewise');
  });

  it('rejects a path SvelteKit would refuse', () => {
    expect(() => parseBasePath('clausewise')).toThrow(/BASE_PATH/);
    expect(() => parseBasePath('/clausewise/')).toThrow(/BASE_PATH/);
  });
});
