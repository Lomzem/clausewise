import { dirname } from 'node:path';
import { plugin } from 'bun';

export const TEST_FETCH_PROXY = 'https://fetch-proxy.test/';

await plugin({
  name: 'sveltekit and vite modules',
  setup(build) {
    build.module('$app/env/public', () => ({
      loader: 'object',
      exports: {
        PUBLIC_FETCH_PROXY: TEST_FETCH_PROXY,
        PUBLIC_CONVEX_URL: undefined,
        PUBLIC_CONVEX_SITE_URL: undefined
      }
    }));
    build.onResolve({ filter: /\?url$/ }, ({ path, importer }) => ({
      path: Bun.resolveSync(path.replace(/\?url$/, ''), dirname(importer)),
      namespace: 'asset-url'
    }));
    build.onLoad({ filter: /.*/, namespace: 'asset-url' }, ({ path }) => ({
      loader: 'object',
      exports: { default: path }
    }));
  }
});
