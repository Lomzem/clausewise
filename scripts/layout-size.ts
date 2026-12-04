const entries = [
  { path: 'src/lib/layout/index.ts', limitBytes: 160_000 },
  { path: 'src/lib/layout/lines.ts', limitBytes: 2_000 }
];

let failed = false;
for (const { path, limitBytes } of entries) {
  const result = await Bun.build({
    entrypoints: [path],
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
    `${path}: ${minified.byteLength} bytes minified, ${gzipped} bytes gzip (limit ${limitBytes})`
  );
  if (gzipped > limitBytes) failed = true;
}
if (failed) process.exit(1);
