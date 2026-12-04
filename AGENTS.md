# clausewise

An iPhone Home Screen PWA that reformats prose into visual-syntactic text: clause rows indented by syntactic depth, part-of-speech color, adjustable type. All parsing runs in the browser. Stack: SvelteKit (Svelte 5 runes, adapter-static), TypeScript strict, Bun, effect, shadcn-svelte with Tailwind v4.

## Lanes

- **Fast lane**, `bun run ci`: format check, syntax-only ESLint with @shadcn/lint, svelte-check, service worker `tsc`, and `bun test`, all in parallel. Run it while iterating. It must finish in 10 s.
- **Comprehensive lane**, `bun run verify`: the fast lane, then `test:layout` (the layout performance test, 20,000 fuzz runs, the 160 KB gzip limit on the layout engine and the 2 KB limit on `src/lib/layout/lines.ts`, and the chapter sample), `vite build`, and the Playwright WebKit iPhone e2e suite. Run it before a push that touches the build, the service worker, the UI, or `src/lib/layout`.

WebKit needs Ubuntu libraries. On any other host, run `bun run verify:container` or `bun run test:e2e:container`, which use the `mcr.microsoft.com/playwright` image of the installed Playwright version.

## Rules

| Rule                                                                                                                                 | Enforced by                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The fast lane finishes within 10 s. When it nears the limit, move work to the comprehensive lane or make a lane cheaper.             | `scripts/time-limit.sh` (`timeout 10`, prints elapsed time) around `bun run ci` in the `fast` job of `.github/workflows/ci.yml` and in the lefthook pre-push hook |
| The comprehensive lane finishes within 5 minutes.                                                                                    | `timeout-minutes: 5` on the `verify` job                                                                                                                          |
| Pages deploys only a build that passed both lanes.                                                                                   | `deploy` job `needs: [fast, verify]`, on push to `main` only                                                                                                      |
| oxfmt is the only formatter.                                                                                                         | `format:check` in the fast lane; oxfmt with `stage_fixed` in pre-commit                                                                                           |
| ESLint stays syntax-only; svelte-check owns types. Type-aware presets cost 3-4x lint time for no catch svelte-check misses here.     | `eslint.config.js`; the 10 s guard fails first if they return                                                                                                     |
| App markup uses shadcn components and theme tokens: no restyled components, raw palette colors, arbitrary values, or inline styles.  | @shadcn/lint rules in `eslint.ui.config.js` under `lint` and the pre-commit ESLint job                                                                            |
| `src/lib/components/ui/**` is shadcn-svelte generator output. Change it with `bunx shadcn-svelte@latest add`, then `bun run format`. | review                                                                                                                                                            |
| Comments state only an external constraint the code cannot express. Code says what it does; names carry intent.                      | review                                                                                                                                                            |
| The e2e container tag matches the installed `@playwright/test`.                                                                      | `scripts/ci-image.test.ts` under `bun test`                                                                                                                       |
| Every commit passes the pre-commit hook: oxfmt and ESLint on staged files, then gitleaks when installed.                             | `lefthook.yml`, installed by `prepare`                                                                                                                            |

## Layout engine

- `src/lib/layout` turns a paragraph string into indented, role-colored lines. UI code that only renders lines imports types and helpers from `src/lib/layout/lines.ts`, which does not pull in compromise; only code that lays out text imports `src/lib/layout/index.ts`. Its rules and the hand-written golden corpus are in `src/lib/layout/corpus/README.md`.
- Write a corpus entry's expected layout by hand from those rules, never from engine output. `must` entries gate the fast lane; `bun run layout:report` prints the exact-match rate and a diff of each miss.
- `bun run layout:sample <file> [maxChars]` prints any text file in the indented form for a check by eye.

## Gotchas

- `BASE_PATH` sets `paths.base` through `scripts/base-path.ts`. CI builds and tests with `BASE_PATH=/clausewise`, the GitHub Pages path. Local builds default to the root. Use the same value for `build` and `test:e2e`.
- `static/manifest.webmanifest` uses relative URLs so it works under any base path.
- `format:check` runs oxfmt with `--threads 1`. Its default pool spins one thread per core (7.3 CPU-s against 0.6 CPU-s on a 12-core host) for no faster finish, and that starves svelte-check, the slowest fast-lane job.
- `scripts/icons.ts` draws every PNG in `static/icons/`. Edit the script and run `bun run icons`; the PNGs are never hand-edited.
