# Security

PR Dashboard holds a GitHub token that can approve and merge pull requests, so it is built to keep that token in this browser, to run only its own code, and to keep the build and deploy pipeline from being turned against it.

## Reporting a problem

Please don't open a public issue. Use **Security → Report a vulnerability** on this repository (private vulnerability reporting).

## What protects the app

| Threat | Protection |
|---|---|
| Someone with your phone, or a copy of the browser's storage | Device lock (`src/lock.ts`). The token is stored only as AES-GCM ciphertext under a key derived from a passkey's PRF output, which the phone releases only after a fingerprint, face or passcode check (user verification is required and checked). The decrypted token is kept in memory only, and dropped after 1 minute in the background, 10 minutes idle, or on *Lock now*. Tokens saved in plain text by older versions are wiped on first load. Without passkey PRF support, a token can be used for the session only and is never saved. |
| Token sent somewhere else | No backend. The token goes only to `api.github.com`; the Content-Security-Policy (`connect-src 'self' https://api.github.com`) makes the browser block any other destination, and the app's request code refuses any URL that isn't on `api.github.com`. |
| Script injection (XSS) stealing the token | CSP `script-src 'self'`: no inline or third-party scripts. All GitHub data is escaped before display; PR descriptions and comments (GitHub's HTML) pass a strict allowlist sanitizer (`src/markdown.ts`) that drops scripts, styles, SVG/MathML, forms and event attributes, and allows only http(s)/mailto links. |
| Clickjacking (tricking a tap on Merge) | The app refuses to run inside a frame (`src/main.ts`). On hosts that send headers: `frame-ancestors 'none'` and `X-Frame-Options: DENY`. |
| Leaking URLs or tokens to other sites | `Referrer-Policy: no-referrer`; external links use `noopener noreferrer`. The service worker never caches API calls. |
| Malicious npm package (e.g. the 2025 Shai-Hulud worm) | Only two dev dependencies (Vite, TypeScript), exact versions, every package pinned with an integrity hash in `package-lock.json`. Install scripts are disabled (`.npmrc`, and `--ignore-scripts` in CI). CI verifies npm registry signatures and fails if a new package wants an install script or comes from another registry. Dependabot waits 7 days before proposing new releases. |
| Hijacked GitHub Action (e.g. the 2025 tj-actions tag rewrite) | Every action is pinned to a full commit SHA; CI fails on an unpinned `uses:`. |
| Workflow token abuse | Workflows grant no permissions by default; each job asks for the minimum (`contents: read` to build; `pages: write` + `id-token: write` only in the deploy job). Checkout doesn't keep credentials. No `pull_request_target`, no secrets, no shared build cache. Pull requests run only read-only checks. |
| Exposed dev server (Vite remote-code-execution advisory GHSA-p4f5-76q4-ffq7) | Vite 8.3.8 (fixed). Dev and preview servers bind to `localhost`; network access is the explicit `npm run dev:lan` / `preview:lan`. |

## Hosting

- **GitHub Pages** (current): CSP comes from the `<meta>` tag the build adds. Pages can't send headers, which is why the frame guard lives in the app.
  - **Shared origin:** every Pages site of an account is served from the same origin, `https://aruncse-dev.github.io`, and browsers give one origin one `localStorage`. Any other Pages site under this account (another repo's Pages, or an `aruncse-dev.github.io` repo) could read what this app saves (the token is encrypted under the passkey, but cached PR data and the ciphertext could be taken, and malicious code on that origin could wait for an unlock). Today no other aruncse-dev repo uses Pages. **Keep it that way**, or serve this app from Vercel or a custom domain, which gets its own origin. `*.vercel.app` sites are separate origins, so Vercel doesn't have this issue.
- **Vercel**: `vercel.json` sets the build and the full header set (CSP with `frame-ancestors`, HSTS, nosniff, Referrer-Policy, Permissions-Policy, COOP). The build fails if `vercel.json` drifts from the headers in `vite.config.ts`.
- **Netlify / Cloudflare Pages**: the build writes the same headers to `dist/_headers`.

## Repository settings to keep on (owner checklist)

These live in GitHub settings, not in code. Check them once:

1. **Settings → Code security**: turn on *Dependabot alerts*, *Dependabot security updates*, *Secret scanning* with *Push protection*, *Private vulnerability reporting*, and *Code scanning → CodeQL default setup*.
2. **Settings → Actions → General**:
   - *Workflow permissions*: **Read repository contents** (not read/write); leave *Allow GitHub Actions to create and approve pull requests* off.
   - *Actions permissions*: allow only GitHub-made actions (or *Require actions to be pinned to a full-length commit SHA* where offered).
   - *Fork pull request workflows*: require approval for all outside contributors.
3. **Settings → Rules → Rulesets** for `main`: require a pull request, block force pushes and deletion, require the *Security checks* workflow to pass.
4. **Settings → Environments → github-pages**: deployment branches = `main` only.
5. **Settings → Pages**: *Enforce HTTPS* on. Don't turn on Pages for any other repository under this account (see *Shared origin* above).
6. Review **Deploy keys**, **Webhooks**, **Collaborators** and **GitHub Apps** for anything you don't recognise. Delete merged branches you no longer need.
7. Your account: two-factor authentication on (passkey or app, not SMS).

## Vercel project settings (if deployed there)

1. **Settings → Git**: connected only to `aruncse-dev/github-dashboard`. Production branch is `main`. Leave *Git Fork Protection* on, so pull requests from forks don't deploy without approval.
2. **Settings → Environment Variables**: none are needed. This app has no server and no secrets. Never add a GitHub token here.
3. **Settings → Deployment Protection**: *Vercel Authentication* on for previews (Standard Protection).
4. Leave **Web Analytics**, **Speed Insights** and the **Vercel Toolbar** off. They inject third-party scripts into the page that holds your token. The CSP blocks them anyway, so they wouldn't work.
5. Team: two-factor authentication on, and no members you don't recognise.

## Using a token safely

- Prefer a **fine-grained** token limited to the repositories you need, with an **expiry** (e.g. 30–90 days) and only the permissions in the README table. Skip *Contents: Read and write* unless you merge from the app.
- Use **Forget token** on shared devices. The device lock protects the saved token, but while the app is unlocked the token is in the page's memory: code running inside the page (a malicious browser extension, for example) could read it then. Keep extensions to a minimum in the browser you use for this.
- The lock protects the token on this device. It doesn't stop a token that's already been copied elsewhere: use short expiries and revoke any token you think was exposed.
- If a token may have leaked, revoke it at GitHub → Settings → Developer settings → Personal access tokens. GitHub's security log shows where it was used.
