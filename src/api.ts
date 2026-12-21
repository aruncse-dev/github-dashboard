// Thin GitHub client. The token is held only in memory while the app is unlocked (at rest it's
// encrypted under the device passkey, see lock.ts) and is sent only to api.github.com
// (the production CSP enforces that too).

const API = 'https://api.github.com';

/**
 * The only place a URL that carries the token is built. Refuses anything that would leave
 * api.github.com (e.g. a path like "@evil.example/x" turning the host into userinfo), so the
 * token can't be sent elsewhere even if a bad path slips through. CSP connect-src backs this up.
 */
function apiUrl(path: string): string {
  const url = new URL(API + path);
  if (!path.startsWith('/') || url.origin !== API || url.username || url.password) {
    throw new GitHubError('Refused to send the token outside api.github.com', 0);
  }
  return url.href;
}
const TOKEN_KEY = 'gh_pr_token';

export const storage = {
  get(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { /* storage blocked: keep working in-memory */ }
  },
  remove(key: string): void {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  },
};

let memoryToken: string | null = null;
export const getToken = (): string | null => memoryToken;
/** Holds the token for this session only (never written to storage). */
export const useToken = (token: string): void => { memoryToken = token; };
/** Drops it from memory (lock); the encrypted copy stays. */
export const dropToken = (): void => { memoryToken = null; };
/**
 * Reads, then wipes, a token saved in plain text by older versions, so it can be re-saved locked.
 * Nothing readable is left behind even if the user never sets up the lock.
 */
export function takeLegacyToken(): string | null {
  const t = storage.get(TOKEN_KEY);
  storage.remove(TOKEN_KEY);
  return t;
}

export class GitHubError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

interface ErrorBody {
  message?: string;
  errors?: Array<{ message?: string; code?: string; field?: string } | string>;
}

function describeError(status: number, body: ErrorBody | null): string {
  const base = body?.message ?? `GitHub returned HTTP ${status}`;
  const details = (body?.errors ?? [])
    .map((e) => (typeof e === 'string' ? e : e.message ?? [e.field, e.code].filter(Boolean).join(' ')))
    .filter(Boolean);
  let msg = details.length ? `${base}: ${details.join('; ')}` : base;
  if (status === 401) msg = 'Bad credentials: the token is invalid, expired or revoked.';
  else if (/SAML|SSO/i.test(msg)) msg += ' (Authorize this token for the organization’s SSO under GitHub → Settings → Tokens.)';
  else if (status === 404) msg += ' (or the token has no access to it)';
  return msg;
}

/**
 * Reads give up after this long. Right after a cold launch the phone's radio is often still waking,
 * so a request can hang instead of failing; without a limit the list would spin forever.
 * Merges and reviews are never cut off (they may still go through on GitHub's side).
 */
const READ_TIMEOUT_MS = 20_000;

async function request<T>(path: string, init: RequestInit = {}, token: string | null = getToken()): Promise<T> {
  // Status 0, not 401: a locked app must never be mistaken for a revoked token (that wipes the vault).
  if (!token) throw new GitHubError('Locked. Unlock to continue.', 0);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
  };
  if (init.body) headers['Content-Type'] = 'application/json';
  // GraphQL is POST but only ever used for queries here.
  const isRead = !init.method || init.method === 'GET' || path === '/graphql';
  const ctrl = isRead ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), READ_TIMEOUT_MS) : undefined;
  try {
    const res = await fetch(apiUrl(path), { ...init, headers, cache: 'no-store', signal: ctrl?.signal });
    if (res.status === 204) return undefined as T;
    const body = await res.json().catch(() => null);
    if (ctrl?.signal.aborted) throw new DOMException('Timed out', 'AbortError');
    if (!res.ok) {
      const sso = ssoUrl(res);
      const msg = sso ? `This organization uses SAML SSO. Authorize the token here: ${sso}` : describeError(res.status, body);
      throw new GitHubError(msg, res.status);
    }
    return body as T;
  } catch (e) {
    if (ctrl?.signal.aborted) {
      throw new GitHubError('GitHub didn’t answer in time. Check your connection, then tap Refresh.', 0);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** GitHub sends `X-GitHub-SSO: required; url=…` when the token isn't authorized for an SSO org. */
function ssoUrl(res: Response): string | null {
  const h = res.headers.get('x-github-sso');
  return h?.match(/url=([^\s;]+)/)?.[1] ?? null;
}

export const isFineGrained = (token: string | null = getToken()): boolean => !!token?.startsWith('github_pat_');

export interface ProbeResult {
  ok: boolean;
  status: number;
  body: unknown;
  message: string;
  scopes: string | null;
  sso: string | null;
}

/** Like `request`, but never throws: used by the token check. */
export async function probe(path: string, init: RequestInit = {}, token: string | null = getToken()): Promise<ProbeResult> {
  if (!token) return { ok: false, status: 0, body: null, message: 'Locked. Unlock to continue.', scopes: null, sso: null };
  try {
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` };
    if (init.body) headers['Content-Type'] = 'application/json';
    const res = await fetch(apiUrl(path), { ...init, headers, cache: 'no-store' });
    const body = await res.json().catch(() => null);
    const gqlErrors = (body as { errors?: Array<{ message: string }> } | null)?.errors;
    const ok = res.ok && !gqlErrors?.length;
    const sso = ssoUrl(res) ?? res.headers.get('x-github-sso');
    const message = ok ? 'OK'
      : gqlErrors?.length ? gqlErrors.map((e) => e.message).join('; ')
      : describeError(res.status, body as ErrorBody | null);
    return { ok, status: res.status, body, message, scopes: res.headers.get('x-oauth-scopes'), sso };
  } catch (e) {
    return { ok: false, status: 0, body: null, message: (e as Error).message, scopes: null, sso: null };
  }
}

// ---------- GraphQL ----------

let onWarning: (msg: string) => void = (msg) => console.warn(msg);
export function setWarningHandler(fn: (msg: string) => void): void {
  onWarning = fn;
}

interface GraphQLResponse<T> {
  data?: T | null;
  errors?: Array<{ message: string; type?: string; path?: Array<string | number> }>;
}

/**
 * GitHub returns `null` in a connection's `nodes` for items the token may not read
 * (e.g. check runs for fine-grained tokens). Drop them, keep `totalCount` in step and
 * record how many were dropped in `hiddenCount`.
 */
function dropHidden<T>(value: T): T {
  if (Array.isArray(value)) return value.map(dropHidden) as T;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of Object.keys(obj)) obj[key] = dropHidden(obj[key]);
    if (Array.isArray(obj.nodes)) {
      const before = obj.nodes.length;
      obj.nodes = obj.nodes.filter((n) => n !== null);
      const hidden = before - (obj.nodes as unknown[]).length;
      if (hidden && typeof obj.totalCount === 'number') obj.totalCount = Math.max(0, obj.totalCount - hidden);
      if (hidden) obj.hiddenCount = hidden;
    }
  }
  return value;
}

const CHECK_FIELDS = new Set(['statusCheckRollup', 'contexts', 'checkSuite', 'checks']);
const isCheckFieldError = (e: { path?: Array<string | number> }) => !!e.path?.some((p) => CHECK_FIELDS.has(String(p)));

export async function graphql<T>(query: string, variables: Record<string, unknown> = {}, quiet = false): Promise<T> {
  const res = await request<GraphQLResponse<T>>('/graphql', {
    method: 'POST',
    body: JSON.stringify({ query, variables }),
  });
  const errors = res.errors ?? [];
  if (!res.data) {
    throw new GitHubError(describeError(200, { message: errors.map((e) => e.message).join('; ') || 'GraphQL error' }), 200);
  }
  // Partial data (e.g. one SAML-protected org hidden from search results): still show what we got.
  const relevant = errors.filter((e) => !isCheckFieldError(e));
  if (relevant.length && !quiet) onWarning(describeError(200, { message: relevant[0].message }));
  return dropHidden(res.data);
}

// ---------- REST ----------

export interface RestUser {
  login: string;
  avatar_url: string;
}

export interface RestPull {
  number: number;
  state: string;
  draft: boolean;
  merged: boolean;
  mergeable: boolean | null;
  mergeable_state: string;
  head: { sha: string; ref: string };
  base: { ref: string };
}

export interface RestFile {
  filename: string;
  previous_filename?: string;
  status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
  blob_url: string;
}

export interface RestCompare {
  status: 'diverged' | 'ahead' | 'behind' | 'identical';
  ahead_by: number;
  behind_by: number;
  merge_base_commit: { sha: string };
  files?: Array<{ filename: string; previous_filename?: string; status: string }>;
}

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';
export type MergeMethod = 'merge' | 'squash' | 'rebase';

const repoPath = (owner: string, repo: string) =>
  `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

/** Branch names may contain "/"; keep those, encode the rest. */
const refPath = (ref: string) => ref.split('/').map(encodeURIComponent).join('/');

export interface RestRepo {
  name: string;
  owner: { login: string; type: string; avatar_url: string };
  description: string | null;
  private: boolean;
  archived: boolean;
  pushed_at: string | null;
  language: string | null;
}

export const rest = {
  /** Validates a token before it is saved. */
  user: (token: string) => request<RestUser>('/user', {}, token),

  /** Repos the token can reach. For fine-grained tokens this is exactly the selected repos. */
  userRepos: () => request<RestRepo[]>('/user/repos?per_page=100&sort=pushed'),

  userOrgs: () => request<Array<{ login: string; avatar_url: string }>>('/user/orgs?per_page=100'),

  /** Workflow runs (Actions: Read). `sha` narrows to one commit; empty = most recent runs. */
  workflowRuns: (owner: string, repo: string, sha: string) =>
    request<{ workflow_runs: import('./actions').WorkflowRun[] }>(
      `${repoPath(owner, repo)}/actions/runs?per_page=100${sha ? `&head_sha=${encodeURIComponent(sha)}` : ''}`),

  runJobs: (owner: string, repo: string, runId: number) =>
    request<{ jobs: import('./actions').Job[] }>(`${repoPath(owner, repo)}/actions/runs/${runId}/jobs?per_page=100`),

  pull: (owner: string, repo: string, n: number) =>
    request<RestPull>(`${repoPath(owner, repo)}/pulls/${n}`),

  files: (owner: string, repo: string, n: number, page: number) =>
    request<RestFile[]>(`${repoPath(owner, repo)}/pulls/${n}/files?per_page=100&page=${page}`),

  /**
   * `base...head`: what head has that base doesn't, since they split (Contents: Read).
   * Files (up to 300) come only with the first page, so one commit per page keeps it small.
   */
  compare: (owner: string, repo: string, base: string, head: string) =>
    request<RestCompare>(`${repoPath(owner, repo)}/compare/${refPath(base)}...${refPath(head)}?per_page=1`),

  review: (owner: string, repo: string, n: number, event: ReviewEvent, body: string) =>
    request<unknown>(`${repoPath(owner, repo)}/pulls/${n}/reviews`, {
      method: 'POST',
      body: JSON.stringify(body ? { event, body } : { event }),
    }),

  /** `sha` makes GitHub refuse the merge if the branch moved since we looked at it. */
  merge: (owner: string, repo: string, n: number, method: MergeMethod, sha: string) =>
    request<{ merged: boolean; message: string }>(`${repoPath(owner, repo)}/pulls/${n}/merge`, {
      method: 'PUT',
      body: JSON.stringify({ merge_method: method, sha }),
    }),
};
