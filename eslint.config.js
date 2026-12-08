import path from 'node:path';
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';
import clausewise from './eslint.rules.js';
import ui, {
  OFF_MAIN_THREAD,
  offMainThreadImport
} from './eslint.ui.config.js';

export default defineConfig(
  includeIgnoreFile(path.resolve(import.meta.dirname, '.gitignore')),
  { ignores: ['convex/_generated/**'] },
  js.configs.recommended,
  ts.configs.recommended,
  svelte.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node }
    },
    plugins: { clausewise },
    rules: {
      'no-undef': 'off',
      'clausewise/fixed-time-limit': 'error',
      'clausewise/file-url-pathname': 'error'
    }
  },
  {
    files: ['**/*.svelte', '**/*.svelte.ts'],
    languageOptions: {
      parserOptions: {
        extraFileExtensions: ['.svelte'],
        parser: ts.parser
      }
    }
  },
  {
    files: ['src/**/*.ts', 'src/**/*.svelte'],
    ignores: ['src/lib/layout/**', 'src/**/*.worker.ts'],
    rules: {
      'no-restricted-syntax': ['error', offMainThreadImport],
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'compromise',
                'compromise/**',
                '#lib/layout/*',
                '!#lib/layout/lines.js',
                '**/layout/*',
                '!**/layout/lines*'
              ],
              message: OFF_MAIN_THREAD
            }
          ]
        }
      ]
    }
  },
  {
    files: [
      '**/*.{test,spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}',
      '**/*_{test,spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'
    ],
    rules: { 'clausewise/fast-lane-imports': 'error' }
  },
  {
    files: ['src/lib/components/ui/**'],
    rules: { 'svelte/no-navigation-without-resolve': 'off' }
  },
  ui
);
