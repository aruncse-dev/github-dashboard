import { defineConfig, type Plugin } from 'vite';
// Read by Vercel before any build runs, so it can't be generated; checked against HEADERS below.
import vercel from './vercel.json';

// Locks the built page down so it can only talk to GitHub's API and load GitHub-hosted images
// (avatars, plus images and badges embedded in PR descriptions, which GitHub proxies via its CDN).
// Applied to production builds only (the dev server needs its own websocket).
const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://*.githubusercontent.com",
  // 'self' lets the service worker (which gets this CSP from sw.js's own headers) cache the app's files.
  "connect-src 'self' https://api.github.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];
const CSP = CSP_DIRECTIVES.join('; ');

/**
 * Response headers for hosts that can send them (Vercel via vercel.json; Netlify and
 * Cloudflare Pages via dist/_headers). GitHub Pages can't: there the CSP comes from the
 * <meta> tag and the app refuses to run inside a frame (see main.ts).
 */
const HEADERS: Record<string, string> = {
  // frame-ancestors only works as a header, not in <meta>.
  'Content-Security-Policy': `${CSP}; frame-ancestors 'none'`,
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function securityHeaders(): Plugin {
  return {
    name: 'security-headers',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}">`);
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: '_headers',
        source: `/*\n${Object.entries(HEADERS).map(([k, v]) => `  ${k}: ${v}`).join('\n')}\n`,
      });
    },
    buildStart() {
      // Fail the build if vercel.json drifts from the headers above.
      const got: Record<string, string> = Object.fromEntries(vercel.headers[0].headers.map((h) => [h.key, h.value]));
      for (const [k, v] of Object.entries(HEADERS)) {
        if (got[k] !== v) this.error(`vercel.json header "${k}" must be:\n  ${v}\nbut is:\n  ${got[k] ?? '(missing)'}`);
      }
    },
  };
}

export default defineConfig({
  // Relative asset paths so the build works under any GitHub Pages sub-path.
  base: './',
  plugins: [securityHeaders()],
  // Only this computer can reach the dev and preview servers. To test on a phone on the same
  // Wi-Fi, opt in with `npm run dev:lan` / `npm run preview:lan` (trusted networks only).
  server: { host: 'localhost', port: 5173, strictPort: true },
  preview: { host: 'localhost', port: 4173, strictPort: true },
  build: { target: 'es2022' },
});
