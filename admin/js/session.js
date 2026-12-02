// admin/js/session.js — the site's own sign-in as a way into the admin (cms-spec.md §8.8).
//
// A site whose backend has accounts and roles of its own names, in
// site.backendSession, the localStorage key its pages already keep their session
// token under and the page where people sign in. The admin is served from the
// same origin, so it reads that same key and sends the token to the site's
// backend ahead of the GitHub sign-in. It only reads: it never writes, copies
// or removes the key, and a plugin is never handed the token.

import { h } from './ui.js';
import { auth, inDemo } from './github.js';

let config = null; // site.backendSession from api/site.json; null on a site without one
let refused = '';  // a token the backend answered 401 to: not sent again until the site stores another
let notice = '';   // what the backend said then

/** Called once at boot with the site block of api/site.json. */
export function configureSession(site) { config = site?.backendSession?.storageKey ? site.backendSession : null; }

const label = () => config.label || 'Sign in with your site account';

/** The site's session token; '' when none is configured or stored, the stored one was refused, or this is the demo ("Try the editor" never acts as a real account). */
export function sessionToken() {
  let token = '';
  try { token = ((config && !inDemo() && localStorage.getItem(config.storageKey)) || '').trim().replace(/^"(.*)"$/, '$1'); } catch { /* private mode */ }
  return token === refused ? '' : token;
}

/** The backend answered 401 to `token` — the session that was sent, or '' when none was left to send (it went while a screen was open): stop sending it and have the admin route again (a token the site stored meanwhile is tried, else the sign-in screen). Returns what to tell the person; '' on a site without the key. */
export function refuseSession(token, why) {
  if (!config) return '';
  refused = token || refused;
  notice = why || 'Your site sign-in was not accepted — sign in again.';
  dispatchEvent(new Event('plain:signed-out')); // app.js routes: the sign-in screen, or on with the GitHub sign-in alone
  return notice;
}

/** The site-account way in: on the sign-in screen above GitHub's, and (no `hint`) above a backend-token form. `enter` goes on when the session is already there. */
export function sessionOffer(enter, hint = 'For the screens that read from this site’s backend. Editing the site needs the GitHub sign-in below.') {
  if (!config || inDemo()) return null;
  return h('div', { class: 'demo-offer' },
    sessionToken()
      ? h('button', { class: 'primary', onclick: enter }, 'Continue with your site account')
      : [notice ? h('p', { class: 'status bad' }, notice) : null, h('a', { class: 'button primary', href: config.signInUrl }, label())],
    hint ? h('p', { class: 'muted' }, hint) : null);
}

/** Sidebar: one line about the sign-in that is missing; null when both are there, or the site has no backendSession. */
export function sessionNote(githubSignIn) {
  if (!config || inDemo() || (auth.signedIn && sessionToken())) return null;
  return auth.signedIn
    ? h('p', { class: 'session-note' }, notice, h('a', { href: config.signInUrl }, label()))
    : h('p', { class: 'session-note' }, 'Editing the site needs the GitHub sign-in.',
        h('button', { class: 'linklike', onclick: githubSignIn }, 'Sign in with GitHub'),
        config.signOutUrl ? h('a', { href: config.signOutUrl }, 'Sign out') : null);
}

/** `#/` for a site account alone: on to the first plugin screen, or a line saying there is none. */
export function operatorHome(siteInfo) {
  const first = (siteInfo.adminScreens || [])[0];
  if (first) location.hash = `#/${first.id}`;
  return h('p', { class: 'empty big' }, first ? 'Loading…' : 'This site has no screens for a site account yet.');
}
