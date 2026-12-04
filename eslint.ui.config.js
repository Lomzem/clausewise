import { plugin as shadcn } from '@shadcn/lint';
import { defineConfig } from 'eslint/config';

const PADDING = String.raw`(?=.*\bp[xytbse]?-)`;
const PILL_SHAPE = String.raw`(?=.*\brounded-full\b)${PADDING}|(?=.*\brounded\b(?!-none))${PADDING}(?=.*\btext-(xs|sm|\[))`;
const PILL = `/${PILL_SHAPE}/`;
const PILL_CLASS = `/${PILL_SHAPE}|\\b(badge|pill|chip)s?\\b/`;
const ROUND_CLASS = String.raw`> SvelteStartTag > SvelteAttribute[key.name="class"] > SvelteLiteral[value=/\brounded-full\b/]`;
export const OFF_MAIN_THREAD =
  'Tag and lay out text only in a Web Worker (*.worker.ts). Main-thread code imports only types and helpers from #lib/layout/lines.js.';
export const offMainThreadImport = {
  selector: String.raw`ImportExpression[source.value=/^compromise($|\x2F)|layout\x2F(?!lines)/]`,
  message: OFF_MAIN_THREAD
};
const NO_PILLS =
  'No badges or pills. Show the value as plain text where it belongs, or use a Button or Toggle for an action.';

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
    'shadcn/require-static-classes': 'error',
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            group: ['**/components/ui/badge', '**/components/ui/badge/**'],
            message: NO_PILLS
          }
        ]
      }
    ],
    'no-restricted-syntax': [
      'error',
      offMainThreadImport,
      {
        selector: `SvelteAttribute[key.name="class"] > SvelteLiteral[value=${PILL_CLASS}]`,
        message: NO_PILLS
      },
      { selector: `Literal[value=${PILL}]`, message: NO_PILLS },
      { selector: `TemplateElement[value.raw=${PILL}]`, message: NO_PILLS },
      {
        selector: `SvelteElement:has(SvelteText[value=/\\S/]) ${ROUND_CLASS}`,
        message: NO_PILLS
      },
      {
        selector: `SvelteElement:has(SvelteMustacheTag:not(SvelteAttribute SvelteMustacheTag)) ${ROUND_CLASS}`,
        message: NO_PILLS
      }
    ]
  }
});
