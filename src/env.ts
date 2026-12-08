import { defineEnvVars } from '@sveltejs/kit/env';

const DEFAULT_FETCH_PROXY = 'https://clausewise-fetch.lawjaylee1.workers.dev';

const optionalOrigin = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? new URL(trimmed).origin : undefined;
};

export const variables = defineEnvVars({
  PUBLIC_FETCH_PROXY: {
    public: true,
    static: true,
    description: 'Origin of the Worker that fetches article HTML for the app.',
    schema: (value) => new URL(value || DEFAULT_FETCH_PROXY).href
  },
  PUBLIC_CONVEX_URL: {
    public: true,
    static: true,
    description: 'Convex deployment origin for optional cloud sync.',
    schema: optionalOrigin
  },
  PUBLIC_CONVEX_SITE_URL: {
    public: true,
    static: true,
    description: 'Convex HTTP/Auth origin for optional cloud sync.',
    schema: optionalOrigin
  }
});
