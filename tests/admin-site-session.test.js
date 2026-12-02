// tests/admin-site-session.test.js — site.backendSession: the site's own
// accounts as a way into the admin (cms-spec.md §8.8).
//
// Same method as tests/plugin-admin-screen.test.js: build the fixture site with
// this engine's admin beside it, boot the built admin against just enough of a
// browser, and look at what it shows and what it sends. This copy of the site
// names a session key and a sign-in page, and has a "desk" plugin whose two
// screens call the backend: one reads through dataScreen, one acts through
// apiFetch. The fixture itself has no backendSession — that half ("nothing
// changes without the key") is in plugin-admin.test.js and
// plugin-admin-screen.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from '../build.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '.tmp-admin-session');
const dist = path.join(root, 'dist');
fs.rmSync(root, { recursive: true, force: true });
fs.cpSync(path.join(here, 'fixtures', 'site'), root, { recursive: true });
for (const dir of ['admin', 'lib']) fs.cpSync(path.join(here, '..', dir), path.join(root, dir), { recursive: true });

const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
write('plugins/desk/plugin.json', JSON.stringify({ name: 'desk', version: '1.0.0', description: 'Test plugin: two screens over the backend.',
  admin: { js: 'admin.js', screens: [{ id: 'desk', label: 'Desk' }, { id: 'desk-act', label: 'Act' }] } }));
write('plugins/desk/admin.js', `export default { screens: {
  desk: (ctx) => { globalThis.deskCtx = ctx; return ctx.dataScreen({ title: 'Desk', path: '/desk/summary', hint: 'Paste the desk token.', render: (data) => ctx.h('p', { class: 'desk-data' }, data.who) }); },
  'desk-act': (ctx) => ctx.h('button', { class: 'desk-act', onclick: () => { globalThis.deskResult = ctx.apiFetch('/desk/act', { method: 'POST' }).then((r) => r.status, (error) => error); } }, 'Act'),
} };
`);
const SESSION = { storageKey: 'authToken', signInUrl: '/auth?return=/admin/', signOutUrl: '/auth?signout=1', label: 'Sign in with your Fixture account' };
const config = JSON.parse(fs.readFileSync(path.join(root, 'site.config.json'), 'utf8'));
write('site.config.json', JSON.stringify({ ...config, site: { ...config.site, backendSession: SESSION }, plugins: [...config.plugins, 'desk'] }));

await build({ root, outDir: dist, quiet: true });
const published = JSON.parse(fs.readFileSync(path.join(dist, 'api', 'site.json'), 'utf8'));

/** Just enough of an element for h(), show() and the dialogs, with its tree inspectable. */
function fakeElement(tag) {
  const el = { tag, attrs: {}, children: [], listeners: {}, classList: { add() {}, remove() {} },
    setAttribute(k, v) { el.attrs[k] = String(v); },
    addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
    append(...c) { el.children.push(...c); }, prepend(...c) { el.children.unshift(...c); }, replaceChildren(...c) { el.children = c; },
    remove() {}, focus() {}, showModal() {}, close() { for (const fn of el.listeners.close || []) fn(); },
    querySelector() { return null; } };
  return el;
}
const all = (el) => (typeof el === 'object' && el ? [el, ...el.children.flatMap(all)] : []);
const byClass = (el, name) => all(el).find((c) => c.attrs.class === name);
const text = (el) => (typeof el === 'string' ? el : el.children.map(text).join(' '));
const click = (el) => el.listeners.click[0]({ target: el, preventDefault() {} });

const app = fakeElement('div');
const body = fakeElement('body');
const windowListeners = {};
const store = {};          // localStorage: empty, so the admin boots on its sign-in screen
const kept = [];           // every value the admin itself wrote to storage, local or session
const tab = {};            // sessionStorage: where the demo keeps its flag
globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { kept.push(String(v)); store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
globalThis.sessionStorage = { getItem: (k) => (k in tab ? tab[k] : null), setItem: (_k, v) => { kept.push(String(v)); }, removeItem() {} };
globalThis.document = { head: fakeElement('head'), body, createElement: fakeElement, getElementById: () => app };
globalThis.window = { addEventListener: (type, fn) => { windowListeners[type] = fn; } };
globalThis.dispatchEvent = (event) => { windowListeners[event.type]?.(); };
// Like a browser's: assigning another hash fires hashchange, assigning the same one does not.
let hash = '#/desk';
globalThis.location = { search: '', hostname: 'fixture.test',
  get hash() { return hash; },
  set hash(value) { if (value !== hash) { hash = value; queueMicrotask(() => windowListeners.hashchange?.()); } } };

// Every request that leaves the admin, with the credential it carried.
const calls = [];
const ok = () => new Response('{"who":"the desk"}');
let backend = ok;
let github = () => new Response('{}', { status: 404 });
globalThis.fetch = async (url, init = {}) => {
  if (String(url) === '../api/site.json') {
    return new Response(JSON.stringify({ ...published, adminScreens: published.adminScreens.map((s) => ({ ...s, module: pathToFileURL(path.join(dist, s.module.split('?')[0])).href + '?' + s.module.split('?')[1] })) }));
  }
  const sent = (init.headers?.Authorization || '').replace(/^Bearer /, '');
  calls.push(`${url} ← ${sent}`);
  return String(url).startsWith('https://backend.fixture.test') ? backend(sent) : github(sent);
};
const refusing = (status, bodyText, only) => (sent) => (only && sent !== only ? ok() : new Response(bodyText, { status }));

const go = (to) => { if (hash === to) windowListeners.hashchange(); else globalThis.location.hash = to; };
async function until(found) {
  for (let i = 0; i < 200 && !found(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  return found();
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
/** Put these keys in localStorage (and nothing else), go to a hash, and wait for an element of that class. */
async function open(keys, to, shown) {
  for (const key of Object.keys(store)) delete store[key];
  Object.assign(store, keys);
  calls.length = 0;
  go(to);
  return until(() => byClass(app, shown));
}
const signin = () => byClass(app, 'signin');
const sidebar = () => byClass(app, 'sidebar');
const links = () => all(sidebar()).filter((el) => el.tag === 'a').map((el) => el.attrs.href);
const GITHUB = { 'plain.token': 'gho_live', 'plain.repo': 'o/r' };
const PLUGIN_LINKS = ['#/stamp', '#/desk', '#/desk-act'];
const CORE_LINKS = ['#/', '#/collection/pages', '#/collection/posts', '#/collection/features', '#/media', '#/navigation', '#/appearance', '#/plugins', '#/backend'];

const stamp = fs.readFileSync(path.join(dist, 'admin', 'index.html'), 'utf8').match(/js\/app\.js(\?v=[0-9a-f]{8})/)[1];
await import(pathToFileURL(path.join(dist, 'admin', 'js', 'app.js')).href + stamp);

// --- 2. the sign-in screen ------------------------------------------------------

test('the key is published in the site block of api/site.json, as written', () => {
  assert.deepEqual(published.site.backendSession, SESSION);
});

test('the sign-in screen offers the site account first, as a link to signInUrl, with GitHub still beside it', async () => {
  const screen = await until(signin);
  assert.ok(screen, 'nobody is signed in: the sign-in screen');
  const order = all(screen).filter((el) => el.tag === 'a' || el.tag === 'input').map((el) => el.attrs.href || el.attrs.type);
  assert.deepEqual(order, ['/auth?return=/admin/', 'text', 'password', 'text'], 'the site link, then GitHub’s repository, token and branch fields');
  const link = all(screen).find((el) => el.tag === 'a');
  assert.deepEqual([text(link), link.attrs.class], ['Sign in with your Fixture account', 'button primary']);
  assert.match(text(screen), /Editing the site needs the GitHub sign-in below\./);
  assert.deepEqual(calls, [], 'and nothing was asked of the backend or of GitHub');
});

// --- 3. operator mode: a site session and no GitHub sign-in ------------------------

test('a site session alone opens the admin with only the plugin screens in the sidebar', async () => {
  assert.equal(text(await open({ authToken: 'jwt-operator' }, '#/desk', 'desk-data')), 'the desk');
  assert.deepEqual(calls, ['https://backend.fixture.test/desk/summary ← jwt-operator']);
  assert.deepEqual(links(), ['#/', ...PLUGIN_LINKS, '/auth?signout=1', 'https://fixture.test'],
    'the brand, the plugin screens, the site’s own sign-out and View site: no Dashboard, content, Media, Navigation, Appearance, Plugins, Backend or Settings');
  assert.ok(!byClass(sidebar(), 'linklike signout'), 'no GitHub “Sign out (owner/repo)”: there is no GitHub sign-in to end');
});

test('one line says that editing needs the GitHub sign-in, with a button that leads to it and a way back', async () => {
  await open({ authToken: 'jwt-operator' }, '#/desk', 'desk-data');
  const note = byClass(sidebar(), 'session-note');
  assert.match(text(note), /^Editing the site needs the GitHub sign-in\. Sign in with GitHub/);

  click(all(note).find((el) => el.tag === 'button'));
  assert.ok(all(signin()).some((el) => el.tag === 'input' && el.attrs.type === 'password'), 'the GitHub sign-in form');
  assert.ok(!all(signin()).some((el) => el.tag === 'a' && el.attrs.href === SESSION.signInUrl), 'no link to sign in on the site: that is already done');
  const back = all(signin()).find((el) => el.tag === 'button' && text(el) === 'Continue with your site account');
  click(back);
  assert.ok(await until(() => byClass(app, 'desk-data')), 'back on the screen');
});

test('the screens that write through GitHub cannot be reached by address, and GitHub is never called', async () => {
  for (const address of ['#/settings', '#/media', '#/navigation', '#/appearance', '#/plugins', '#/backend', '#/collection/posts', '#/edit/posts/hello-world', '#/new/posts', '#/welcome']) {
    await open({ authToken: 'jwt-operator' }, '#/desk', 'desk-data');
    assert.ok(await open({ authToken: 'jwt-operator' }, address, 'stamp-screen'), `${address} → the first plugin screen`);
    assert.equal(hash, '#/stamp');
  }
  assert.ok(!calls.some((call) => call.includes('api.github.com')));
});

test('#/ leads to the first plugin screen, or says that the site has none', async () => {
  await open({ authToken: 'jwt-operator' }, '#/desk', 'desk-data');
  assert.ok(await open({ authToken: 'jwt-operator' }, '#/', 'stamp-screen'));
  assert.equal(hash, '#/stamp');

  const siteInfo = globalThis.deskCtx.siteInfo, screens = siteInfo.adminScreens;
  siteInfo.adminScreens = [];
  assert.equal(text(await open({ authToken: 'jwt-operator' }, '#/', 'empty big')), 'This site has no screens for a site account yet.');
  assert.match(text(byClass(sidebar(), 'session-note')), /Editing the site needs the GitHub sign-in\./);
  siteInfo.adminScreens = screens;
});

test('with both sign-ins everything is in the sidebar, and the backend is called with the site session', async () => {
  await open({ authToken: 'jwt-both', ...GITHUB }, '#/desk', 'desk-data');
  assert.deepEqual(links(), ['#/', ...CORE_LINKS, ...PLUGIN_LINKS, '#/settings', 'https://fixture.test']);
  assert.ok(!byClass(sidebar(), 'session-note'), 'nothing is missing, so no line about it');
  assert.equal(text(byClass(sidebar(), 'linklike signout')), 'Sign out (o/r)');
  assert.deepEqual(calls, ['https://backend.fixture.test/desk/summary ← jwt-both']);
});

test('GitHub alone on a site with a session key: the sidebar offers the site’s sign-in, nothing else changes', async () => {
  await open(GITHUB, '#/desk', 'desk-data');
  assert.deepEqual(calls, ['https://backend.fixture.test/desk/summary ← gho_live']);
  assert.deepEqual(links(), ['#/', ...CORE_LINKS, ...PLUGIN_LINKS, '#/settings', '/auth?return=/admin/', 'https://fixture.test']);
  assert.equal(text(byClass(sidebar(), 'session-note')).trim(), 'Sign in with your Fixture account');
});

// --- 1. which credential goes to the backend -----------------------------------------

test('token order: a pasted backend token, else the site session, else the GitHub sign-in', async () => {
  const sent = async (keys) => { await open(keys, '#/desk', 'desk-data'); return calls.map((call) => call.split(' ← ')[1]); };
  assert.deepEqual(await sent({ 'plain.backend.token': 'pasted', authToken: 'jwt-order', ...GITHUB }), ['pasted']);
  assert.deepEqual(await sent({ authToken: 'jwt-order', ...GITHUB }), ['jwt-order']);
  assert.deepEqual(await sent(GITHUB), ['gho_live']);
  assert.deepEqual(await sent({ authToken: '"jwt-order"', ...GITHUB }), ['jwt-order'], 'a token the site stored as a JSON string goes without its quotes');
  assert.deepEqual(await sent({ authToken: '  ', ...GITHUB }), ['gho_live'], 'an empty value is no session');

  // apiFetch chooses the same way.
  const act = async (keys) => { click(await open(keys, '#/desk-act', 'desk-act')); await globalThis.deskResult; return calls; };
  assert.deepEqual(await act({ authToken: 'jwt-order', ...GITHUB }), ['https://backend.fixture.test/desk/act ← jwt-order']);
  assert.deepEqual(await act({ 'plain.backend.token': 'pasted', authToken: 'jwt-order' }), ['https://backend.fixture.test/desk/act ← pasted']);
});

test('a plugin is handed no token, and the admin never copies the session anywhere', async () => {
  await open({ authToken: 'jwt-secret', ...GITHUB }, '#/desk', 'desk-data');
  const ctx = globalThis.deskCtx;
  assert.deepEqual(Object.keys(ctx).sort(), ['apiFetch', 'askText', 'confirm', 'dataScreen', 'h', 'options', 'path', 'siteInfo', 'toast'], 'the screen context is what it was');
  assert.doesNotMatch(JSON.stringify([ctx.siteInfo, ctx.options, ctx.path]), /jwt-secret|gho_live/);
  assert.deepEqual(store, { authToken: 'jwt-secret', ...GITHUB }, 'localStorage holds what it held');
  assert.ok(!kept.some((value) => /jwt-/.test(value)), 'no session token was ever written to localStorage or sessionStorage by the admin');
  assert.ok(calls.every((call) => call.startsWith('https://backend.fixture.test/')), 'and it went to the site’s backend only');
});

// --- 4. refusals, and signing out -----------------------------------------------------

test('a 401 in operator mode returns to the sign-in screen with the backend’s message, and leaves the site’s key alone', async () => {
  backend = refusing(401, '{"error":"Your session has ended. Sign in again."}');
  const screen = await open({ authToken: 'jwt-ended' }, '#/desk', 'signin');
  assert.equal(text(byClass(screen, 'status bad')), 'Your session has ended. Sign in again.');
  assert.ok(all(screen).some((el) => el.tag === 'a' && el.attrs.href === SESSION.signInUrl), 'with the way to sign in again');
  assert.equal(store.authToken, 'jwt-ended', 'the site’s own key is not deleted');

  // The refused token is not sent again, whatever address is opened…
  calls.length = 0;
  go('#/desk'); await settle();
  assert.ok(signin());
  assert.deepEqual(calls, []);

  // …and a token the site stores after that is a new session.
  backend = ok;
  assert.ok(await open({ authToken: 'jwt-renewed' }, '#/desk', 'desk-data'));
  assert.deepEqual(calls, ['https://backend.fixture.test/desk/summary ← jwt-renewed']);
});

test('a 401 that says nothing gets the admin’s own sentence; one from apiFetch reaches the screen that called', async () => {
  backend = refusing(401, 'Unauthorized');
  assert.equal(text(byClass(await open({ authToken: 'jwt-bare' }, '#/desk', 'signin'), 'status bad')), 'Your site sign-in was not accepted — sign in again.');

  backend = refusing(401, '{"message":"This account was closed."}');
  click(await open({ authToken: 'jwt-closed' }, '#/desk-act', 'desk-act'));
  const error = await globalThis.deskResult;
  assert.deepEqual([error.message, error.status], ['This account was closed.', 401]);
  assert.equal(text(byClass(await until(signin), 'status bad')), 'This account was closed.');
  backend = ok;
});

test('a 403 with a reason is shown on the screen and ends nothing; a bare 403 asks for a backend token as before', async () => {
  backend = refusing(403, '{"error":"Only an Admin can open the desk."}');
  const shown = await open({ authToken: 'jwt-member' }, '#/desk', 'data-view');
  await until(() => /Only an Admin/.test(text(shown)));
  assert.match(text(shown), /Refresh.*Change token.*Only an Admin can open the desk\./);
  assert.ok(!signin() && sidebar(), 'still in the admin');

  click(await open({ authToken: 'jwt-member' }, '#/desk-act', 'desk-act'));
  const error = await globalThis.deskResult;
  assert.deepEqual([error.message, error.status], ['Only an Admin can open the desk.', 403]);
  assert.ok(!signin(), 'apiFetch: thrown to the screen, not a sign-out');
  assert.deepEqual(calls, ['https://backend.fixture.test/desk/act ← jwt-member'], 'the session is still the credential');

  backend = refusing(403, '');
  const bare = await open({ authToken: 'jwt-member' }, '#/desk', 'data-view');
  await until(() => byClass(bare, 'data-auth'));
  assert.match(text(bare), /Paste the desk token\./);
  backend = ok;
});

test('with both sign-ins, a refused session falls back to the GitHub sign-in and the sidebar says what the backend said', async () => {
  backend = refusing(401, '{"error":"Your session has ended."}', 'jwt-stale');
  assert.ok(await open({ authToken: 'jwt-stale', ...GITHUB }, '#/desk', 'desk-data'), 'the screen opened again with the next credential');
  assert.deepEqual(calls, ['https://backend.fixture.test/desk/summary ← jwt-stale', 'https://backend.fixture.test/desk/summary ← gho_live']);
  assert.deepEqual(store, { authToken: 'jwt-stale', ...GITHUB }, 'neither sign-in was removed');
  const note = byClass(sidebar(), 'session-note');
  assert.match(text(note), /^Your session has ended\. Sign in with your Fixture account$/);
  assert.equal(all(note).find((el) => el.tag === 'a').attrs.href, SESSION.signInUrl);
  backend = ok;
});

test('Sign out ends the GitHub sign-in only: the site’s key stays, and the site’s own sign-out is offered', async () => {
  await open({ authToken: 'jwt-leaving', ...GITHUB }, '#/desk', 'desk-data');
  click(byClass(sidebar(), 'linklike signout'));
  const dialog = body.children.filter((el) => el.tag === 'dialog').pop();
  click(all(dialog).find((el) => el.tag === 'button' && text(el) === 'Sign out'));
  await until(() => !store['plain.token'] && byClass(sidebar(), 'session-note'));

  assert.deepEqual(store, { authToken: 'jwt-leaving', 'plain.repo': 'o/r' }, 'only the admin’s own token was removed');
  assert.ok(await until(() => byClass(app, 'desk-data')), 'the plugin screen is still open, now for the site account');
  const out = all(byClass(sidebar(), 'session-note')).find((el) => el.tag === 'a');
  assert.deepEqual([text(out), out.attrs.href], ['Sign out', '/auth?signout=1']);

  // signOutUrl is optional: without it there is no sign-out link to offer.
  const session = globalThis.deskCtx.siteInfo.site.backendSession;
  delete session.signOutUrl;
  await open({ authToken: 'jwt-leaving' }, '#/desk', 'desk-data');
  assert.deepEqual(links(), ['#/', ...PLUGIN_LINKS, 'https://fixture.test']);
  session.signOutUrl = SESSION.signOutUrl;
});

// --- an ended GitHub sign-in beside a site session ----------------------------------

test('with both sign-ins, an expired GitHub sign-in returns to the sign-in screen and keeps the address', async () => {
  github = () => new Response('{"message":"Bad credentials"}', { status: 401 });
  for (const address of ['#/media', '#/edit/posts/hello-world', '#/']) {
    const screen = await open({ authToken: 'jwt-morning', ...GITHUB }, address, 'signin');
    assert.ok(screen, `${address}: the sign-in screen, not the first plugin screen`);
    await settle();
    assert.ok(signin() && !sidebar(), `${address}: and it stays`);
    assert.equal(hash, address, 'the address is kept for after the sign-in');
    assert.ok(all(screen).some((el) => el.tag === 'input' && el.attrs.type === 'password'), 'the GitHub form');
    assert.ok(all(screen).some((el) => el.tag === 'button' && text(el) === 'Continue with your site account'), 'and the way on with the site account');
    assert.deepEqual(store, { authToken: 'jwt-morning', 'plain.repo': 'o/r' }, 'the dead GitHub token is gone, the site’s key is not');
  }
  // Continuing with the site account opens the plugin screens, as for anyone without the GitHub sign-in.
  click(all(signin()).find((el) => el.tag === 'button' && text(el) === 'Continue with your site account'));
  assert.ok(await until(() => byClass(app, 'stamp-screen')));
  assert.equal(text(all(byClass(sidebar(), 'session-note')).find((el) => el.tag === 'button')), 'Sign in with GitHub');
  github = () => new Response('{}', { status: 404 });

  // On a plugin screen, which needs no GitHub, the screen opens again for the site account.
  await open({ authToken: 'jwt-morning', ...GITHUB }, '#/desk', 'desk-data');
  delete store['plain.token']; windowListeners['plain:signed-out'](); // what gh() does on a 401
  assert.ok(await until(() => byClass(app, 'desk-data') && byClass(sidebar(), 'session-note')) && !signin());
  assert.equal(hash, '#/desk');
});

// --- a 401 is judged by the token that was sent ---------------------------------------

test('a 401 to a session the site has replaced meanwhile refuses the old token only, and the new one is tried', async () => {
  let release;
  backend = (sent) => (sent === 'jwt-old' ? new Promise((resolve) => { release = () => resolve(new Response('{"error":"ended"}', { status: 401 })); }) : ok());
  await open({ authToken: 'jwt-old' }, '#/desk', 'data-view');
  await until(() => release);
  store.authToken = 'jwt-new'; // the site's own page, in another tab, signed in again
  release();
  assert.ok(await until(() => byClass(app, 'desk-data')), 'the screen opened with the new session');
  assert.deepEqual(calls, ['https://backend.fixture.test/desk/summary ← jwt-old', 'https://backend.fixture.test/desk/summary ← jwt-new']);
  assert.ok(!signin());
  backend = ok;
});

test('a site session that went away while a screen was open: the next 401 returns to the sign-in screen, not to the token form', async () => {
  const view = await open({ authToken: 'jwt-leaving' }, '#/desk', 'data-view');
  await until(() => byClass(app, 'desk-data'));
  delete store.authToken; // signed out on the site, in another tab
  backend = refusing(401, '{"error":"Sign in first."}');
  calls.length = 0;
  click(all(view).find((el) => el.tag === 'button' && text(el) === 'Refresh'));
  assert.equal(text(byClass(await until(signin), 'status bad')), 'Sign in first.');
  assert.deepEqual(calls, ['https://backend.fixture.test/desk/summary ← ']);

  // apiFetch the same.
  backend = ok;
  const act = await open({ authToken: 'jwt-leaving' }, '#/desk-act', 'desk-act');
  delete store.authToken;
  backend = refusing(401, '{"error":"Sign in first."}');
  click(act);
  const error = await globalThis.deskResult;
  assert.deepEqual([error.message, error.status], ['Sign in first.', 401]);
  assert.ok(await until(signin));
  backend = ok;
});

// --- the token form says how to sign in on the site -----------------------------------

test('a refused pasted token with a site session beside it: the form offers the site account, which is then used', async () => {
  backend = refusing(401, '', 'old-pasted');
  const view = await open({ authToken: 'jwt-valid', 'plain.backend.token': 'old-pasted' }, '#/desk', 'data-view');
  await until(() => byClass(view, 'data-auth'));
  assert.deepEqual(calls, ['https://backend.fixture.test/desk/summary ← old-pasted']);
  click(all(view).find((el) => el.tag === 'button' && text(el) === 'Continue with your site account'));
  assert.ok(await until(() => byClass(app, 'desk-data')));
  assert.deepEqual(calls.slice(1), ['https://backend.fixture.test/desk/summary ← jwt-valid']);
  assert.deepEqual(store, { authToken: 'jwt-valid' }, 'the refused pasted token is forgotten; the site’s key is as it was');
  backend = ok;
});

test('a backend that takes only the site’s accounts: the token form carries what it said and the link to sign in', async () => {
  github = () => new Response('{}');
  backend = refusing(401, '{"error":"Your session has ended."}');
  // Both sign-ins, the session has ended: the GitHub token is tried, refused too, and GitHub says it is still good.
  const both = await open({ authToken: 'jwt-ended', ...GITHUB }, '#/desk', 'data-view');
  await until(() => byClass(both, 'data-auth'));
  assert.deepEqual(calls.map((call) => call.split(' ← ')[1]), ['jwt-ended', 'gho_live', 'gho_live']);
  assert.equal(text(byClass(both, 'status bad')), 'Your session has ended.');
  assert.deepEqual(all(both).filter((el) => el.tag === 'a').map((el) => [text(el), el.attrs.href]), [['Sign in with your Fixture account', SESSION.signInUrl]]);
  assert.match(text(both), /Paste the desk token\./, 'the token form is still there, below');

  // GitHub alone: the same link, on the screen that needs it.
  const alone = await open(GITHUB, '#/desk', 'data-view');
  await until(() => byClass(alone, 'data-auth'));
  assert.ok(all(alone).some((el) => el.tag === 'a' && el.attrs.href === SESSION.signInUrl));

  // A bare 403 to the session itself is not a missing sign-in: the form alone, as before.
  backend = refusing(403, '');
  const member = await open({ authToken: 'jwt-member' }, '#/desk', 'data-view');
  await until(() => byClass(member, 'data-auth'));
  assert.ok(!all(member).some((el) => el.tag === 'a' || text(el) === 'Continue with your site account'));
  backend = ok; github = () => new Response('{}', { status: 404 });
});

// --- "Try the editor" ---------------------------------------------------------------

test('in the demo the site session is not used: a demo visitor’s screens never act as the real account', async () => {
  tab['plain.demo'] = '1';
  await open({ authToken: 'jwt-real' }, '#/desk', 'desk-data');
  assert.deepEqual(calls, ['https://backend.fixture.test/desk/summary ← demo']);
  assert.ok(!byClass(sidebar(), 'session-note'), 'and nothing in the demo points at the site’s sign-in');
  delete tab['plain.demo'];
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
