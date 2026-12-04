const limitBytes = 160_000;

const result = await Bun.build({
  entrypoints: ['src/lib/layout/index.ts'],
  target: 'browser',
  minify: true
});
if (!result.success) {
  console.error(result.logs.join('\n'));
  process.exit(1);
}
const output = result.outputs[0];
if (!output) throw new Error('Bun.build returned no output');
const minified = new Uint8Array(await output.arrayBuffer());
const gzipped = Bun.gzipSync(minified, { level: 9 }).byteLength;

console.log(
  `layout engine bundle: ${minified.byteLength} bytes minified, ${gzipped} bytes gzip (limit ${limitBytes})`
);
if (gzipped > limitBytes) process.exit(1);
