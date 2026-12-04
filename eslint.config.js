import path from 'node:path';
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';
import ui from './eslint.ui.config.js';

const OFF_MAIN_THREAD =
  'Tag and lay out text only in a Web Worker (*.worker.ts). Main-thread code imports only types and helpers from #lib/layout/lines.js.';

export default defineConfig(
  includeIgnoreFile(path.resolve(import.meta.dirname, '.gitignore')),
  js.configs.recommended,
  ts.configs.recommended,
  svelte.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node }
    },
    rules: { 'no-undef': 'off' }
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
    files: ['src/lib/components/ui/**'],
    rules: { 'svelte/no-navigation-without-resolve': 'off' }
  },
  ui
);
