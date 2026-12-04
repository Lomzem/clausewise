import path from 'node:path';
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';
import ui, {
  OFF_MAIN_THREAD,
  offMainThreadImport
} from './eslint.ui.config.js';

const fixedTimeLimit = {
  selector: String.raw`Program:has(MemberExpression[object.name=/^(performance|Date|Bun|process)$/][property.name=/^(now|nanoseconds|hrtime)$/]) CallExpression[callee.property.name=/^toBeLessThan(OrEqual)?$/]:matches([arguments.0.type="Literal"], [arguments.0.name=/^[A-Z][A-Z0-9_]*$/]):not([callee.object.arguments.0.name=/ratio/i], [callee.object.arguments.0.operator="/"])`,
  message:
    'Speed checks compare two times measured in the same run, never a time with a fixed limit: GitHub runners differ by about 1.5x. Use expectLinear or expectRatioBelow from scripts/speed.ts.'
};
const fileUrlPathname = {
  selector: 'MemberExpression[property.name="pathname"]:has(MetaProperty)',
  message:
    'A file URL pathname keeps %20 and other escapes, so the path breaks in a directory with a space. Use fileURLToPath(new URL(…, import.meta.url)) or import.meta.dirname.'
};
const repoSyntax = [fixedTimeLimit, fileUrlPathname];
const FAST_LANE_TEST =
  'A *.test.ts file runs in the 10 s fast lane. A test that starts ESLint, jsdom, pdf.js, or a browser goes in a *.verify.ts file under test:layout, test:import, or test:lint-rules.';

export default defineConfig(
  includeIgnoreFile(path.resolve(import.meta.dirname, '.gitignore')),
  js.configs.recommended,
  ts.configs.recommended,
  svelte.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node }
    },
    rules: {
      'no-undef': 'off',
      'no-restricted-syntax': ['error', ...repoSyntax]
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
      'no-restricted-syntax': ['error', offMainThreadImport, ...repoSyntax],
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
    files: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'eslint',
                'jsdom',
                'pdfjs-dist',
                'pdfjs-dist/**',
                '@playwright/test'
              ],
              message: FAST_LANE_TEST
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
