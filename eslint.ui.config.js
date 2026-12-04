import { plugin as shadcn } from '@shadcn/lint';
import { defineConfig } from 'eslint/config';

export default defineConfig({
  files: ['src/**/*.svelte'],
  ignores: ['src/lib/components/ui/**'],
  plugins: { shadcn },
  rules: {
    'shadcn/no-restyle': 'error',
    'shadcn/no-raw-colors': 'error',
    'shadcn/no-arbitrary-values': 'error',
    'shadcn/no-inline-styles': 'error',
    'shadcn/no-unknown-classes': 'error',
    'shadcn/require-static-classes': 'error'
  }
});
