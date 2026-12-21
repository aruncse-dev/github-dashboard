# GitHub Dashboard (PR Dashboard)

A small, mobile-friendly page for doing quick pull-request work on GitHub from anywhere:
pick an org and repo (with ★ favourites), list open and closed PRs, see review and CI check status, view changed files and diffs, submit a review (approve, request changes or comment), and merge. A **Code** view browses any branch of the repo, file by file.

**The token never leaves your browser, and it's locked behind your phone's fingerprint, face or passcode.** There's no backend. After you sign in, the app creates a passkey and saves the token only encrypted with a key that passkey produces after a biometric or passcode check (WebAuthn PRF). It asks again every time the app opens, after 1 minute in the background, after 10 minutes idle, or when you tap the lock icon. The token is sent only to `https://api.github.com`, and the production Content-Security-Policy (`connect-src 'self' https://api.github.com`) makes the browser block requests anywhere else. Browsers that can't do this (no passkey PRF support) can use a token for the current session only; it's never saved.

## Run locally

```bash
npm ci               # exact versions from package-lock.json; install scripts are off (.npmrc)
npm run dev          # http://localhost:5173 (this computer only)
```

The dev and preview servers listen on `localhost` only. A dev server reachable from the network is an attack surface (Vite has had remote-code-execution and file-read advisories for exactly that setup), so exposing it is opt-in. To test on a phone on the same **trusted** Wi-Fi, prefer the **production preview**: it doesn't reload while code is being edited, and it loads exactly like the deployed site (CSP active):

```bash
npm run build && npm run preview:lan   # http://<your-ip>:4173
npm run dev:lan                        # dev server on the network, if you must
```

Stop it when you're done, and never run the `:lan` scripts on public or shared Wi-Fi. If the phone can't connect, allow incoming connections for Node in macOS **System Settings → Network → Firewall**.

`mock.html` is the original clickable design mock with sample data (open `/mock.html#demo` on the dev server).

## Deploy publicly (GitHub Pages, free)

1. Create a GitHub repository and push this folder to its `main` branch.
2. In the repo, go to **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. The included workflow (`.github/workflows/deploy.yml`) builds and publishes on every push to `main`.
4. Open `https://aruncse-dev.github.io/github-dashboard/` on any device and sign in with your token.

The site contains no secrets, so the repo can be public. Each device and browser keeps its own token. Use **Forget token** (the sign-out icon) on shared devices.

Other static hosts work the same way: upload the `dist/` folder to Cloudflare Pages, Netlify or Vercel. They also get full security headers (including clickjacking protection): `vercel.json` for Vercel, and the generated `dist/_headers` for Netlify and Cloudflare Pages. See [SECURITY.md](SECURITY.md).

## Install as an app

The site is an installable web app (PWA): `public/manifest.webmanifest`, icons in `public/icons/`, and a service worker `public/sw.js`.
- **Android / desktop Chrome or Edge:** use the browser's own install prompt or menu → *Install app*.
- **iPhone / iPad (Safari):** Share → *Add to Home Screen*.

It opens full-screen with its own icon. The service worker caches only the app's own files, so it opens instantly and even offline. It never caches GitHub API calls or the token. A new deploy is picked up on the next launch, because pages load network-first.

Installing needs **HTTPS**, so use the GitHub Pages (or Vercel) URL. A plain `http://192.168.x.x` address on the local network can be added to the home screen on iPhone, but it won't install or cache on Android, and the device lock (passkeys) only works over HTTPS: there the token can be used for the session only.

### iPhone and iPad

- **Needs iOS / iPadOS 18 or later**, with passkeys in iCloud Keychain (on by default). Older versions can't use the device lock, so the app offers *Use for this session only* and saves nothing.
- **Add it to the Home Screen.** In a Safari tab, iOS deletes a website's saved data after 7 days without a visit; the encrypted token would go with it and you'd sign in again. Home Screen apps keep their data.
- The first time, iOS asks to save a passkey named *PR Dashboard* and confirms with Face ID, Touch ID or your passcode. If your browser needs it, the app asks for one more tap (*Finish*) to complete the setup. After that, each unlock is one Face ID / Touch ID prompt.
- The passkey syncs through iCloud Keychain, but the encrypted token stays on the device where you signed in: on a new device, sign in there too.

## Token permissions

| Token type | Needs |
|---|---|
| **Classic** (simplest) | `repo`, `read:org` |
| **Fine-grained** | Resource owner = the org. Repository access = the repos you want. Organization permissions: none. Repository permissions by feature: |

| Feature | Fine-grained permission |
|---|---|
| Anything (always on) | Metadata: Read (automatic) |
| PR list, details, files changed, labels, comments | Pull requests: Read |
| CI status from external systems (Jenkins, Vercel…) | Commit statuses: Read |
| GitHub Actions results: jobs, steps, durations | Actions: Read |
| Approve / request changes / comment | Pull requests: Read and write |
| Code view, “View file”, likely conflicting files | Contents: Read |
| Merge | Contents: Read and write |

Fine-grained tokens have **no "Checks" permission**: GitHub offers it only to GitHub Apps, and no other permission (Workflows, write access…) unlocks it. So with a fine-grained token:

- **GitHub Actions** results come from the Actions API instead (Actions: Read): every job of the head commit's workflow runs, with steps, on cards and in PR details.
- **External CI** that posts commit statuses (Jenkins, Vercel…) shows via Commit statuses: Read.
- **Checks created by other GitHub Apps** (e.g. Semgrep) can't be read. PR details says so and links to the checks on GitHub; when GitHub's overall state shows such a check failing or running, the card and details flag it.

Classic tokens (`repo`) read every check run directly, including their error annotations. Use one if you need app checks.

The smallest useful token: **Pull requests: Read**, **Commit statuses: Read** and **Actions: Read**. Make Pull requests *Read and write* to approve, and add *Contents: Read and write* only if you merge from the app.


Notes for fine-grained tokens:
- They can't list your organizations. The app works out the orgs from the repositories the token can reach, or you can type an org name in the org picker.
- Many orgs require an owner to **approve** fine-grained tokens (Organization → Settings → Personal access tokens → Pending requests). Until then the token reaches nothing in that org.
- If anything is missing, use **Check token access**. It's offered on the error box and on empty lists, tests each request the app needs, and has **Copy report** to share the result. The report never contains the token.

If your org enforces SAML SSO, authorize the token for the org (GitHub → Settings → Developer settings → Tokens → *Configure SSO*). The app shows an SSO hint when GitHub rejects a request for that reason.

## How it works

| Feature | GitHub API |
|---|---|
| PR list with review state, checks, conflicts, counts | GraphQL `search(type: ISSUE)`, newest PR number first, 10 per page + Load more |
| Org picker | GraphQL `viewer.organizations` (cached) |
| Repo picker | 30 most recently updated repos (one request, cached), plus live GraphQL `search(type: REPOSITORY)` as you type |
| Search suggestions | Qualifiers, recent searches, authors and branches from loaded PRs, repo labels via GraphQL `repository.labels` |
| PR details (tap a card) | GraphQL `node(id)`: checks with status and duration, reviews, description, latest commits and comments. A check's summary and annotations load on tap via the `CheckRun` node. Refreshes every 15 s while checks are running. Raw CI logs aren't available in the browser |
| Files changed and diffs | REST `GET /repos/{o}/{r}/pulls/{n}/files`. Full paths (they wrap, never cut off), search (path words, or *In diffs* for the changed lines too, with highlights; `/` focuses it), jump-to-file, collapse/expand all, “View file” for the whole file at the PR head |
| Diff zoom | A−/A+, pinch (touch), ctrl/⌘ + scroll or trackpad pinch (desktop), keys `+` `−` `0`; `w` wraps long lines, `f` is full screen. Line numbers stay put when scrolling sideways; file headers stay on top. One setting for all code views (`gh_pr_code_view`) |
| Key checks (per repo) | Chosen in the **Checks:** chip or PR details → *Key checks*. Card counts use only matching checks (name or workflow contains the text, `*` wildcard), e.g. `orion-test` for orion, `npm test` for rigel. Failures outside them show as `+N ✕`. Stored per browser (`gh_pr_keychecks_v1`) |
| Conflicts | Cards say **Conflicts** (PRs GitHub still reports as UNKNOWN are re-checked a few times). PR details lists *likely* conflicting files: files changed in the PR and on the base branch since they split (REST `compare/{head}...{base}`), and marks them in Files changed. GitHub doesn’t expose the exact conflicts; *Resolve on GitHub* opens its editor |
| Code view | GraphQL `repository.refs` (branches, newest first, with their open PR) and `object(expression: "branch:path")` for folders and files |
| Review | REST `POST /repos/{o}/{r}/pulls/{n}/reviews`. Hidden on your own PRs (GitHub forbids self-approval); Approve is disabled if you already approved |
| Merge | Shown only for non-draft PRs where your permission is write/maintain/admin. REST `PUT /repos/{o}/{r}/pulls/{n}/merge` (sends the head SHA, so it never merges commits you didn't see) |

**Favourites, cache and defaults.**
- Star (☆) orgs and repos in the pickers. Favourites always come first, and the pickers open on the Favourites tab.
- The org list and each org's 30 most recently updated repos are cached in `localStorage` (`gh_pr_cache_v2`). The app fetches them only the first time, or when you tap **Sync** in a picker. Typing in the repo picker searches every repo in the org on GitHub. The header ↻ button reloads PRs only.
- A single repository is always selected; there's no "all repositories" view. On load the app restores your last org and repo. If there isn't one, it picks the first favourite org and its first favourite repo, falling back to the most recently updated repo.
- **Forget token** clears the encrypted token, the cache and the last selection, but keeps favourites (`gh_pr_favs`). The passkey stays in your phone's password manager (named *PR Dashboard*) and is reused at the next sign-in; delete it there if you stop using the app.

The search box accepts GitHub search syntax (`author:name`, `label:bug`, `head:branch`, `base:main`, `review:approved`, `status:failure`, `created:>=2026-01-01`, `#123`). A suggestion dropdown offers these filters and their values, plus your recent searches. Use ↑/↓ and Enter, or tap.

## Project layout

```
index.html        app shell and dialogs
src/main.ts       state, rendering and event wiring
src/code.ts       Code view: branch picker, folders, file viewer
src/zoom.ts       zoom / wrap / full screen for diffs and files
src/keychecks.ts  per-repo key checks for card counts
SECURITY.md       threat model, protections and the repository settings checklist
vercel.json       Vercel build + security headers (checked against vite.config.ts)
.npmrc            no install scripts, exact versions
.github/          deploy + security-check workflows (SHA-pinned), Dependabot
src/api.ts        token storage, plus REST and GraphQL fetch helpers
src/queries.ts    GraphQL queries, types and check-status helpers
src/ui.ts         icons, escaping, toasts, dialogs and diff rendering
src/suggest.ts    search-box autocomplete (filters, values, recent searches)
src/favorites.ts  starred orgs and repos
src/cache.ts      local cache of orgs and recent repos
public/           manifest, service worker, app icons (copied as-is into the build)
design/           source SVGs for the maskable and Apple icons
src/styles.css    GitHub-style theme (light/dark), mobile-first layout
vite.config.ts    CSP injection for builds, dev server on 0.0.0.0
```
