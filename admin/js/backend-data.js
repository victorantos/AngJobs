// admin/js/backend-data.js — the admin's plugin API for backend-backed screens.
//
// One factory: point it at a named service and a path, hand it a render
// function, and it deals with sign-in, loading, 401 re-prompting, errors and
// refresh. It authenticates with your GitHub sign-in by default (backends in
// GitHub mode — Admin:Repo), or with the site's own session where the site has
// one (site.backendSession, session.js); a pasted admin token is the fallback
// for static-token backends. Each is sent only to your backend.
//
// The Feedback and Insights screens were once written out here in full; they
// now live in `plugins/feedback/admin.js` and `plugins/sales-analytics/admin.js`
// as ordinary consumers of this factory, which is what any plugin can be.

import { h } from './ui.js';
import { auth, repoInfo } from './github.js';
import { sessionToken, refuseSession, sessionOffer } from './session.js';

const TOKEN_KEY = 'plain.backend.token';   // fallback static token for backends not in GitHub mode

// The one place a credential is chosen. A pasted backend token wins when
// present (static-token backends), then the site's own session
// (site.backendSession); otherwise the GitHub sign-in is used.
function pastedToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}
function backendToken() { return pastedToken() || sessionToken() || auth.token; }

// A refusal while the GitHub sign-in is the credential usually means that
// sign-in has expired (a GitHub App's user tokens last about eight hours) —
// not that the backend wants a token of its own. Ask GitHub: on a 401, gh()
// drops the token and fires `plain:signed-out`, so the admin goes back to the
// sign-in screen and, once signed in, to the screen you were on. Without this
// the screen offered the backend-token form, and the only way out was to sign
// out by hand. A site session has nobody else to ask: the backend's own 401 ends
// it (`why` is what it said), a 403 does not. `token` is the credential that was
// sent, so a refusal is never laid on one stored since. Returns what to tell the person, or ''.
async function signInExpired(status, why, token) {
  if (token && token === pastedToken()) return '';
  if (!token || token !== auth.token) return status === 401 ? refuseSession(token, why) : ''; // the site session, or nothing at all
  try { await repoInfo(); return ''; } catch (error) { return error.status === 401 ? 'Your GitHub sign-in has expired — sign in again.' : ''; }
}

// What the backend itself said about a refusal: the first of `error`, `detail`, `message`, `title` of a JSON body (or a bare JSON string, or a short plain-text body) that says something — "Forbidden" or "Unauthorized" alone is only the status again; '' if nothing does.
async function said(response) {
  const text = (await response.text().catch(() => '')).trim();
  let body = text.length <= 200 && !text.startsWith('<') ? text : ''; // plain text, unless it parses as JSON
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return [body, body?.error, body?.detail, body?.message, body?.title].map((s) => (typeof s === 'string' ? s.trim() : '')).find((s) => s && !/^(forbidden|unauthorized)\.?$/i.test(s)) || '';
}

/**
 * Call a named service with the operator's credentials attached, and hand back
 * the raw Response.
 *
 * `dataScreen` covers reading. This covers everything else — uploading a file,
 * deleting a record — which a screen otherwise could not do, because a plugin
 * is deliberately never given the GitHub token. It gets this instead: the
 * credential is attached here and never exposed to the caller.
 *
 * Content-Type is left alone so a FormData body keeps its multipart boundary;
 * set it yourself for JSON.
 *
 * @param {object} siteInfo   parsed api/site.json
 * @param {string} path       path on the service, e.g. '/api/admin/cv/'
 * @param {object} [init]     fetch init, plus `service` (default 'backend')
 * @returns {Promise<Response>}
 * @throws {Error} on 401/403: `message` is the backend's own when it sent one, `status` is the HTTP status
 */
export async function apiFetch(siteInfo, path, { service = 'backend', headers, ...init } = {}) {
  const api = (siteInfo.services || {})[service] || '';
  if (!api) throw new Error(`No "${service}" service is set — add it to "services" in site.config.json.`);
  const token = backendToken();
  const response = await fetch(`${api}${path}`, {
    ...init,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(headers || {}) },
  });
  if (response.status === 401 || response.status === 403) {
    const why = await said(response);
    const message = (await signInExpired(response.status, why, token)) || why || 'Your backend refused that request — sign in again, or set its admin token on a screen that reads from it.';
    throw Object.assign(new Error(message), { status: response.status });
  }
  return response;
}
const num = (n) => Number(n || 0).toLocaleString('en-US');
const pct = (a, b) => `${b ? Math.round((a / b) * 1000) / 10 : 0}%`;
const when = (s) => { const d = new Date(s); return isNaN(d) ? String(s || '') : d.toLocaleString(); };

// Resolve a named service, fetch `path` with the operator's credential (backendToken above),
// prompting on 401/403, and hand the parsed JSON to render(). h() sets strings as textContent,
// so backend data is inert in the DOM — no escaping needed.
//
// Exported as the admin's plugin API: a plugin's admin module receives this in
// its context and gets sign-in, loading, 401 re-prompting, error and refresh
// handling for free — without ever touching the GitHub token itself.
export function dataScreen(siteInfo, { title, path, hint, render, service = 'backend' }) {
  const api = (siteInfo.services || {})[service] || '';
  const body = h('div', { class: 'data-view' });
  const screen = h('div', {},
    h('header', { class: 'screen-head' }, h('h1', {}, title)),
    h('div', { class: 'cards' }, h('section', { class: 'card' }, body)));
  if (!api) {
    body.append(service === 'backend'
      ? h('p', { class: 'muted' }, 'No backend connected. Connect one on the ', h('a', { href: '#/backend' }, 'Backend'), ' screen first — that’s where this data comes from.')
      : h('p', { class: 'muted' }, `No "${service}" service is set. Add it to "services" in site.config.json — that’s where this data comes from.`));
    return screen;
  }
  const bar = () => h('p', { class: 'update-actions' },
    h('button', { onclick: load }, 'Refresh'),
    h('button', { class: 'linklike', onclick: () => { forget(); askToken(); } }, 'Change token'));
  const forget = () => { try { localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ } };
  function askToken(sent) {
    const input = h('input', { type: 'password', placeholder: 'backend admin token', autocomplete: 'off' });
    body.replaceChildren(h('form', { class: 'data-auth', onsubmit: (event) => {
      event.preventDefault();
      const value = input.value.trim(); if (!value) return;
      try { localStorage.setItem(TOKEN_KEY, value); } catch { /* private mode */ }
      load();
    } }, h('p', { class: 'muted' }, hint), h('label', {}, 'Backend admin token', input), h('button', { class: 'primary' }, 'View')));
    // On a site with accounts of its own the way on is usually the site's sign-in, not a token: offer it, unless the session itself is what was just refused.
    const offer = sent && sent === sessionToken() ? null : sessionOffer(() => { forget(); load(); }, ''); if (offer) body.prepend(offer);
  }
  async function load() {
    body.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    const token = backendToken();
    try {
      const res = await fetch(`${api}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (res.status === 401 || res.status === 403) {
        const why = await said(res);
        if (await signInExpired(res.status, why, token)) return;
        // A 403 that says why is an answer to someone the backend recognised, not a request for a token: show its words. A bare 403, or any 401, asks for one.
        return res.status === 403 && why ? body.replaceChildren(bar(), h('p', { class: 'muted' }, why)) : askToken(token);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body.replaceChildren(bar(), render(await res.json()));
    } catch (error) {
      body.replaceChildren(bar(), h('p', { class: 'muted' }, `Couldn’t reach your backend (${error.message}). Check the URL and its CORS.`));
    }
  }
  load();
  return screen;
}
