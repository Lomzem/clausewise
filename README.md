# clausewise

A free iPhone Home Screen app that reformats prose for easier reading. Each clause gets its own row, indented by syntactic depth, with part-of-speech coloring and adjustable typography. All parsing runs on the device.

Live at https://lomzem.github.io/clausewise/. In Safari, tap Share, then Add to Home Screen.

This is the scaffold. Paste, blog URL, PDF, and EPUB input come in later releases.

## Develop

```sh
bun install
bun run dev
```

## Checks

| Command                        | What it runs                                                                                                                                  | Budget                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `bun run ci`                   | Fast lane: oxfmt check, ESLint with @shadcn/lint, svelte-check, service worker type check, `bun test`, in parallel                            | 10 s, enforced in CI and pre-push |
| `bun run verify`               | Comprehensive lane: the fast lane, the layout performance, fuzz, and chapter checks, `vite build`, and the Playwright WebKit iPhone e2e suite | 5 min in CI                       |
| `bun run layout:report`        | Exact-match rate of the layout engine against the golden corpus, with a diff of each miss                                                     |                                   |
| `bun run layout:sample <file>` | Print a text file as indented clause rows                                                                                                     |                                   |
| `bun run verify:container`     | The comprehensive lane, with e2e in the Playwright Docker image, for hosts without WebKit's Ubuntu libraries                                  |                                   |
| `bun run format`               | Format every file with oxfmt                                                                                                                  |                                   |

To build for GitHub Pages locally, set `BASE_PATH=/clausewise` for both `bun run build` and `bun run test:e2e`.

Pushes to `main` deploy to GitHub Pages after both lanes pass.
