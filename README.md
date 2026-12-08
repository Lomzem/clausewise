# clausewise

A free iPhone Home Screen app that reformats prose for easier reading. Each clause gets its own row, indented by syntactic depth, with indent guides, line numbers, sparse semantic cue highlighting, and adjustable typography. All parsing runs on the device.

Live at https://clausewise.lomzem.dev/. In Safari, tap Share, then Add to Home Screen.

Import pasted text, a web article link, or a PDF, EPUB, or plain text file. A link such as `https://clausewise.lomzem.dev/#url=<encoded link>` or `#text=<encoded text>` opens an import directly, for example from an iOS Shortcut.

When the browser allows storage, each import is saved on the device with your reading place. If it cannot save, the document stays open but is gone after you close it. The home screen lists saved documents, most recently opened first. Importing the same link or file again opens the saved copy. The trash button in the reader removes a document, with Undo for a few seconds.

## Optional cloud sync

Cloud sync is opt-in via Google or GitHub sign-in from the home screen (`Sign in`).

- **Anonymous (default):** 100% on-device. The app makes zero network or WebSocket connections to Convex or Cloudflare R2 while signed out.
- **Signed in:** Library metadata, aliases, tombstones, and reading places sync through Convex, and compressed parsed document blobs (`gzip`) are stored in Cloudflare R2 under your account. Reader typography settings remain per-device.

## Share from Safari with an iOS Shortcut

1. In the Shortcuts app, create a new shortcut and name it `clausewise`.
2. Open its details and turn on **Show in Share Sheet**. Set it to receive **URLs** only.
3. Add the action **URL Encode** and set its input to **Shortcut Input**.
4. Add the action **Text** with `https://clausewise.lomzem.dev/#url=` followed by the **URL Encoded Text** variable.
5. Add the action **Open URLs** with the **Text** from step 4.

In Safari, tap Share, then `clausewise`. The app opens the article, or the saved copy if you imported it before.

## Blog fetch Worker

Most blogs do not allow cross-origin reads, so the app imports articles through its own Cloudflare Worker at `https://clausewise-fetch.lawjaylee1.workers.dev/?url=<encoded URL>`. It fetches public `http(s)` pages without cookies or credentials, follows at most 5 redirects, and accepts only HTML up to 5 MiB within 10 s. It returns the page as UTF-8 HTML with the final URL in `X-Final-URL`, or a JSON `{ "error": ... }` with a 4xx or 5xx status.

The endpoint is public: any client outside a browser can call it with any `Origin` header. The origin check only limits which browser origins get a CORS grant: `https://clausewise.lomzem.dev`, `https://lomzem.github.io`, and `http://localhost` or `http://127.0.0.1` on any port. A request with any other `Origin`, or none, gets 403 with no CORS header. Cloudflare platform errors, such as error 1102 when the Worker exceeds its resource limits, also carry no CORS header. In both cases the browser reports a network error, not the JSON body.

Privacy: the Worker sees each article URL you import. It stores nothing and keeps no logs beyond Cloudflare's defaults; Workers observability is off.

## Develop

```sh
bun install
bun run dev
```

## Checks

| Command                        | What it runs                                                                                                                                  | Budget                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `bun run ci`                   | Fast lane: oxfmt check, ESLint with @shadcn/lint, svelte-check, service worker, fetch Worker, and Convex type checks, `bun test`, in parallel | 10 s, enforced in CI and pre-push |
| `bun run verify`               | Comprehensive lane: the fast lane, the layout performance, fuzz, and chapter checks, `vite build`, and the Playwright WebKit iPhone e2e suite | 5 min in CI                       |
| `bun run layout:report`        | Exact-match rate of the layout engine against the golden corpus, with a diff of each miss                                                     |                                   |
| `bun run layout:sample <file>` | Print a text file as indented clause rows                                                                                                     |                                   |
| `bun run verify:container`     | The comprehensive lane, with e2e in the Playwright Docker image, for hosts without WebKit's Ubuntu libraries                                  |                                   |
| `bun run format`               | Format every file with oxfmt                                                                                                                  |                                   |

The production app builds at the root path (`BASE_PATH=""`) and deploys to Cloudflare Pages (`clausewise.lomzem.dev`). To build under a subpath locally, set `BASE_PATH` to the same value for both `bun run build` and `bun run test:e2e`.

Pushes to `main` deploy the Convex backend, the fetch Worker, and the verified Cloudflare Pages build after both lanes pass.
