import { defineEnvVars } from '@sveltejs/kit/env';

const DEFAULT_FETCH_PROXY = 'https://clausewise-fetch.lawjaylee1.workers.dev';

export const variables = defineEnvVars({
  PUBLIC_FETCH_PROXY: {
    public: true,
    static: true,
    description: 'Origin of the Worker that fetches article HTML for the app.',
    schema: (value) => new URL(value || DEFAULT_FETCH_PROXY).href
  }
});
