import { defaultMaxChars, golden } from '../src/lib/layout/corpus/golden.ts';
import { layoutParagraph, renderLines } from '../src/lib/layout/index.ts';

const results = golden.map((entry) => ({
  entry,
  received: renderLines(
    layoutParagraph(entry.text, { maxChars: entry.maxChars ?? defaultMaxChars })
  )
}));
const mismatches = results.filter(
  ({ entry, received }) => received !== entry.expected
);
const must = results.filter(({ entry }) => entry.tier === 'must');
const mustPassed = must.filter(
  ({ entry, received }) => received === entry.expected
);
const matched = results.length - mismatches.length;

const block = (text: string, other: string): string => {
  const otherLines = other.split('\n');
  return text
    .split('\n')
    .map(
      (line, index) => `  ${line === otherLines[index] ? ' ' : '!'} | ${line}`
    )
    .join('\n');
};

for (const { entry, received } of mismatches) {
  console.log(`\n✗ ${entry.id} (${entry.tier})`);
  console.log('  expected:');
  console.log(block(entry.expected, received));
  console.log('  received:');
  console.log(block(received, entry.expected));
}

console.log(
  `\nexact match: ${matched}/${results.length} (${((100 * matched) / results.length).toFixed(1)}%)`
);
console.log(`must: ${mustPassed.length}/${must.length} pass`);
