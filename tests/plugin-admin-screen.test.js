// tests/plugin-admin-screen.test.js — a plugin's screen, opened by the real admin.
//
// tests/plugin-admin.test.js covers the two halves separately: what the build
// publishes, and backend-data.js on its own. This one joins them. It builds the
// fixture site (whose "stamp" plugin contributes a screen) with this engine's
// admin beside it, then boots the built admin (dist/admin/js/app.js — it
// imports ../lib/, which exists only after the build) against just enough of a
// browser, and looks at what the screen was handed.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from '../build.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '.tmp-admin-screen');
const dist = path.join(root, 'dist');
fs.rmSync(root, { recursive: true, force: true });
fs.cpSync(path.join(here, 'fixtures', 'site'), root, { recursive: true });
for (const dir of ['admin', 'lib']) fs.cpSync(path.join(here, '..', dir), path.join(root, dir), { recursive: true });

// A second plugin, "ops", written into this copy only (the fixture itself is the
// golden build): two screens sharing one stylesheet, a module split over a
// subfolder, and a screen the test can hold back while it is loading.
const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
write('plugins/ops/plugin.json', JSON.stringify({ name: 'ops', version: '1.0.0', description: 'Test plugin: two admin screens.', options: { pageSize: 50 },
  admin: { js: 'admin.js', css: 'admin.css', files: ['lib/gate.js', 'names.js'], screens: [{ id: 'ops', label: 'Operations' }, { id: 'ops-log', label: 'Log' }] } }));
write('plugins/ops/admin.css', '.ops-screen { font-weight: 600; }\n');
write('plugins/ops/names.js', "export const hook = 'opsGate';\n");
write('plugins/ops/lib/gate.js', `import { hook } from '../names.js';
// #/ops/slow stays "Loading…" until the test resolves or rejects this.
export const gate = () => new Promise((resolve, reject) => { globalThis[hook] = { resolve, reject }; });
`);
write('plugins/ops/admin.js', `import { gate } from './lib/gate.js';
const screen = (id) => async (ctx) => {
  globalThis.opsSiteInfo = ctx.siteInfo;
  if (ctx.path[0] === 'slow') await gate();
  return ctx.h('p', { class: 'ops-screen', 'data-screen': id, 'data-path': JSON.stringify(ctx.path), 'data-options': JSON.stringify(ctx.options) });
};
export const later = () => import('./lib/gate.js');
export default { screens: { ops: screen('ops'), 'ops-log': screen('ops-log') } };
`);
const config = JSON.parse(fs.readFileSync(path.join(root, 'site.config.json'), 'utf8'));
write('site.config.json', JSON.stringify({ ...config, plugins: [...config.plugins, 'ops'] }));

await build({ root, outDir: dist, quiet: true });
const published = JSON.parse(fs.readFileSync(path.join(dist, 'api', 'site.json'), 'utf8'));

/** Just enough of an element for h(), show() and the dialogs, with its tree inspectable. */
function fakeElement(tag) {
  const el = { tag, attrs: {}, children: [], listeners: {}, classList: { add() {}, remove() {} },
    setAttribute(k, v) { el.attrs[k] = String(v); },
    addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
    append(...c) { el.children.push(...c); }, replaceChildren(...c) { el.children = c; },
    remove() {}, focus() {}, showModal() {}, close() { for (const fn of el.listeners.close || []) fn(); },
    querySelector(selector) { return all(el).find((c) => selector === `link[href="${c.attrs.href}"]`) || null; } };
  return el;
}
const all = (el) => (typeof el === 'object' && el ? [el, ...el.children.flatMap(all)] : []);
const byClass = (el, name) => all(el).find((c) => c.attrs.class === name);

const app = fakeElement('div');
const head = fakeElement('head');
const body = fakeElement('body');
const windowListeners = {};
const store = { 'plain.token': 'gho_live', 'plain.repo': 'o/r' };
globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { head, body, createElement: fakeElement, getElementById: () => app };
globalThis.window = { addEventListener: (type, fn) => { windowListeners[type] = fn; } };
globalThis.location = { hash: '#/stamp', search: '', hostname: 'fixture.test' };
// The admin reads ../api/site.json and imports each screen's module by the URL
// in it. That URL is site-absolute, which a browser resolves against the site
// and Node against the disk root — so point it at the same published file.
globalThis.fetch = async (url) => (String(url) === '../api/site.json'
  ? new Response(JSON.stringify({ ...published, adminScreens: published.adminScreens.map((s) => ({ ...s, module: pathToFileURL(path.join(dist, s.module.split('?')[0])).href + '?' + s.module.split('?')[1] })) }))
  : new Response('', { status: 404 }));

/** Go to a hash the way a browser does, and wait for the screen to be shown. */
const realSetTimeout = globalThis.setTimeout;
const go = (hash) => { globalThis.location.hash = hash; windowListeners.hashchange(); };
async function until(found) {
  for (let i = 0; i < 200 && !found(); i++) await new Promise((resolve) => realSetTimeout(resolve, 5));
  return found();
}
async function open(hash, shown = 'stamp-screen') {
  if (hash) go(hash);
  return until(() => byClass(app, shown));
}

// index.html loads js/app.js with the build's ?v= stamp, and the admin's other
// modules import it by that same URL — any other spelling would boot it twice.
const stamp = fs.readFileSync(path.join(dist, 'admin', 'index.html'), 'utf8').match(/js\/app\.js(\?v=[0-9a-f]{8})/)[1];
await import(pathToFileURL(path.join(dist, 'admin', 'js', 'app.js')).href + stamp);

test('a screen receives its plugin’s resolved options: manifest defaults under pluginOptions.<name>', async () => {
  // The fixture's manifest says note: "default-note", its site.config.json says "from-config".
  assert.deepEqual(published.pluginOptions, { stamp: { note: 'from-config', unchanged: 'keep' }, ops: { pageSize: 50 } });
  const screen = await open();
  assert.ok(screen, 'the stamp screen is shown');
  assert.equal(screen.attrs['data-note'], 'from-config');
  assert.ok(all(app).some((el) => el.tag === 'a' && el.attrs.href === '#/stamp' && el.attrs.class === 'current'), 'its sidebar link is current');
});

test('the plugin’s stylesheet is linked once, with the build’s stamp, however often its screen opens', async () => {
  const [entry] = published.adminScreens;
  assert.equal(entry.css, `/plugins/stamp/admin.css${stamp}`, 'stamped like the module, so a deploy refreshes it');
  assert.equal(entry.module, `/plugins/stamp/admin.js${stamp}`);
  assert.ok(fs.existsSync(path.join(dist, 'plugins', 'stamp', 'admin.css')));

  await open('#/stamp');
  await open('#/stamp');
  const links = all(head).filter((el) => el.tag === 'link');
  assert.deepEqual(links.map((el) => el.attrs), [{ rel: 'stylesheet', href: entry.css }]);
});

test('a screen can import a sibling module published through admin.files, stamped like every admin import', async () => {
  const module = fs.readFileSync(path.join(dist, 'plugins', 'stamp', 'admin.js'), 'utf8');
  assert.ok(module.includes(`from './admin-label.js${stamp}'`), 'the relative import carries the stamp, so the sibling is refreshed with the module');
  const screen = await open('#/stamp');
  assert.deepEqual(screen.children, ['stamp'], 'the label came from admin-label.js');
});

// --- sub-routes ---------------------------------------------------------------
// #/<id>/<rest…> reaches the screen as ctx.path. The admin does not keep a
// screen alive across hash changes: each one opens the screen again with the
// new path. Module scope is what survives (the module is imported once).

test('the rest of the hash reaches the screen as path: decoded segments, [] when there are none', async () => {
  assert.equal((await open('#/stamp')).attrs['data-path'], '[]');
  assert.equal((await open('#/stamp/campaigns/42')).attrs['data-path'], '["campaigns","42"]');
  assert.equal((await open('#/stamp/tag/caf%C3%A9%20%2F%20bar')).attrs['data-path'], '["tag","café / bar"]', 'each segment is decoded, so an encoded slash stays inside its segment');
  assert.equal((await open('#/stamp/')).attrs['data-path'], '[]', 'a trailing slash adds no empty segment');
  assert.ok(all(app).some((el) => el.tag === 'a' && el.attrs.href === '#/stamp' && el.attrs.class === 'current'), 'the sidebar link stays current on a sub-route');
});

test('a hash change inside a screen opens it again: a new element, the same module', async () => {
  const first = await open('#/stamp/a');
  const second = await open('#/stamp/b');
  assert.notEqual(first, second, 'the screen function ran again and returned a new element');
  assert.equal(Number(second.attrs['data-opened']), Number(first.attrs['data-opened']) + 1, 'module-level state carried over');
});

// --- toast, confirm, askText ----------------------------------------------------
// The admin's own message and dialogs, handed to the screen so it has no reason
// to call alert(), confirm() or prompt(). The fixture screen asks before it
// "stamps", then reports the outcome in a toast.

const text = (el) => (typeof el === 'string' ? el : el.children.map(text).join(''));
const dialogs = () => body.children.filter((el) => el.tag === 'dialog');
const toasts = () => body.children.filter((el) => el.tag === 'div' && /^toast /.test(el.attrs.class)).map((el) => `${el.attrs.class}: ${text(el)}`);
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('confirm asks in the admin’s dialog and resolves true only for the confirming button', async (t) => {
  // toast() removes itself with timers; don't let them hold the test process open.
  globalThis.setTimeout = (fn, ms) => realSetTimeout(fn, ms).unref();
  t.after(() => { globalThis.setTimeout = realSetTimeout; });

  const screen = await open('#/stamp');
  const click = screen.listeners.click[0];

  click();
  const [dialog] = dialogs();
  assert.equal(dialog.attrs.class, 'ask');
  assert.equal(text(all(dialog).find((el) => el.tag === 'h2')), 'Stamp it?');
  assert.equal(text(all(dialog).find((el) => el.tag === 'p')), 'Ink is permanent.');
  const buttons = all(dialog).filter((el) => el.tag === 'button');
  assert.deepEqual(buttons.map((el) => [text(el), el.attrs.class]), [['Cancel', ''], ['Stamp', 'danger']]);
  buttons[1].listeners.click[0]();
  await settle();
  assert.deepEqual(toasts(), ['toast toast-success: Stamped.'], 'true → the screen’s toast');

  click();
  all(dialogs()[1]).find((el) => el.tag === 'button').listeners.click[0](); // Cancel
  await settle();
  click();
  dialogs()[2].close(); // Escape closes the dialog without choosing
  await settle();
  assert.deepEqual(toasts().slice(1), ['toast toast-success: Left blank.', 'toast toast-success: Left blank.'], 'Cancel and Escape are both false');
});

test('askText is the admin’s one-line prompt: the text, or null when cancelled', async () => {
  // The whole context, by name — the screen API is exactly this and nothing else.
  assert.equal((await open('#/stamp')).attrs['data-context'], 'apiFetch askText confirm dataScreen h options path siteInfo toast');
  const { askText } = await import(pathToFileURL(path.join(dist, 'admin', 'js', 'ui.js')).href + stamp);
  const before = dialogs().length;
  const answer = askText({ title: 'Name this stamp', value: 'Received' });
  const dialog = dialogs()[before];
  assert.equal(all(dialog).find((el) => el.tag === 'input').attrs.value, 'Received');
  all(dialog).filter((el) => el.tag === 'button').find((el) => text(el) === 'Cancel').listeners.click[0]();
  assert.equal(await answer, null);
});

test('confirm resolves exactly true or false, never null: false for Cancel and for Escape', async () => {
  // The screen above only branches on the answer; this reads the value itself.
  const { confirm } = await import(pathToFileURL(path.join(dist, 'admin', 'js', 'ui.js')).href + stamp);
  const last = () => dialogs()[dialogs().length - 1];
  const button = (label) => all(last()).filter((el) => el.tag === 'button').find((el) => text(el) === label);

  const escaped = confirm('Delete this contact?');
  assert.deepEqual([text(button('Cancel')), button('OK').attrs.class], ['Cancel', 'primary'], 'the defaults: an OK button that is not destructive');
  last().close(); // Escape closes the dialog without choosing
  assert.strictEqual(await escaped, false);

  const cancelled = confirm('Delete this contact?');
  button('Cancel').listeners.click[0]();
  assert.strictEqual(await cancelled, false);

  const confirmed = confirm('Delete this contact?', { label: 'Delete' });
  button('Delete').listeners.click[0]();
  assert.strictEqual(await confirmed, true);
});

// --- a second plugin: two screens, several files, a slow screen ------------------
// "ops" is written into the test's copy of the site at the top of this file.

const opsShown = () => byClass(app, 'ops-screen');
const stylesheets = () => all(head).filter((el) => el.tag === 'link').map((el) => el.attrs.href);

test('two screens of one plugin share one stylesheet link, and each gets the plugin’s options', async () => {
  const [ops, log] = published.adminScreens.filter((s) => s.plugin === 'ops');
  assert.deepEqual([ops.id, log.id, ops.css, log.css], ['ops', 'ops-log', `/plugins/ops/admin.css${stamp}`, `/plugins/ops/admin.css${stamp}`]);

  const first = await open('#/ops', 'ops-screen');
  assert.deepEqual([first.attrs['data-screen'], first.attrs['data-options']], ['ops', '{"pageSize":50}']);
  const second = await open('#/ops-log/today', 'ops-screen');
  assert.deepEqual([second.attrs['data-screen'], second.attrs['data-path'], second.attrs['data-options']], ['ops-log', '["today"]', '{"pageSize":50}']);
  await open('#/ops', 'ops-screen');
  assert.deepEqual(stylesheets(), [`/plugins/stamp/admin.css${stamp}`, `/plugins/ops/admin.css${stamp}`], 'one link per plugin, not per screen or per open');
});

test('admin.files publishes into subfolders, and every relative import in a plugin module is stamped', () => {
  const read = (file) => fs.readFileSync(path.join(dist, 'plugins', 'ops', file), 'utf8');
  assert.ok(read('admin.js').includes(`import { gate } from './lib/gate.js${stamp}';`), 'a static import');
  assert.ok(read('admin.js').includes(`import('./lib/gate.js${stamp}')`), 'a dynamic import()');
  assert.ok(read('lib/gate.js').includes(`from '../names.js${stamp}';`), 'an import that climbs out of a subfolder');
  // The ops screens above could only open because those stamped imports resolve.
});

// The admin has always opened a screen by awaiting it and then showing it. With
// sub-routes a screen per record is the normal case, and such a screen waits
// for its backend before it returns: open campaign 41, then 42 before 41 has
// answered, and 41 used to land on top of 42 under 42's address.
test('a screen still loading when the address changes again never replaces the newer one', async (t) => {
  const token = store['plain.token'];
  t.after(() => { store['plain.token'] = token; });
  const held = async (hash) => { go(hash); const gate = await until(() => globalThis.opsGate); delete globalThis.opsGate; return gate; };

  let slow = await held('#/ops/slow/41');
  const fast = await open('#/ops/fast/42', 'ops-screen');
  assert.equal(fast.attrs['data-path'], '["fast","42"]');
  slow.resolve();
  await settle(); await settle();
  assert.equal(opsShown(), fast, 'the slow screen resolved after the newer one was shown, and was dropped');

  // The same when the overtaken screen fails: no error screen over the newer one.
  slow = await held('#/ops/slow/41');
  const log = await open('#/ops-log', 'ops-screen');
  slow.reject(new Error('campaign 41 could not be loaded'));
  await settle(); await settle();
  assert.equal(opsShown(), log);
  assert.ok(!byClass(app, 'error-screen'), 'a failure of the overtaken screen is not shown');

  // And when the admin went back to its sign-in screen meanwhile (an expired
  // sign-in found by apiFetch): what the screen then returns or throws is dropped.
  slow = await held('#/ops/slow/41');
  delete store['plain.token'];
  windowListeners['plain:signed-out']();
  const signin = () => all(app).find((el) => el.tag === 'input' && el.attrs.type === 'password');
  assert.ok(signin(), 'the sign-in screen');
  slow.reject(new Error('Your GitHub sign-in has expired — sign in again.'));
  await settle(); await settle();
  assert.ok(signin() && !byClass(app, 'error-screen'), 'still the sign-in screen');
  store['plain.token'] = token;

  // Nothing is dropped while the address stays put: a slow screen is shown when
  // it is ready, and its failure is reported.
  slow = await held('#/ops/slow/7');
  assert.ok(byClass(app, 'loading') && !opsShown(), 'Loading… while it waits');
  slow.resolve();
  assert.equal((await until(opsShown)).attrs['data-path'], '["slow","7"]');
  slow = await held('#/ops/slow/8');
  slow.reject(new Error('campaign 8 could not be loaded'));
  assert.match(text(await until(() => byClass(app, 'error-screen'))), /campaign 8 could not be loaded/);
});

// site.backendSession (tests/admin-site-session.test.js) lets a site's own
// accounts in. This fixture does not have the key, so nothing of it may show:
// a session token of the site's lying in localStorage opens nothing, the
// sign-in screen is GitHub's alone, and the sidebar is the one it always was.
test('a site without site.backendSession: GitHub is the only way in and the sidebar is unchanged', async (t) => {
  assert.ok(!('backendSession' in published.site));
  const token = store['plain.token'];
  t.after(() => { delete store.authToken; store['plain.token'] = token; });
  store.authToken = 'a-site-session';

  await open('#/stamp');
  const hrefs = all(byClass(app, 'sidebar')).filter((el) => el.tag === 'a').map((el) => el.attrs.href);
  assert.deepEqual(hrefs, ['#/', '#/', '#/collection/pages', '#/collection/posts', '#/collection/features', '#/media', '#/navigation', '#/appearance', '#/plugins', '#/backend',
    '#/stamp', '#/ops', '#/ops-log', '#/settings', 'https://fixture.test']);
  assert.ok(!byClass(app, 'session-note'));
  assert.equal(text(byClass(app, 'linklike signout')), 'Sign out (o/r)');

  delete store['plain.token'];
  go('#/stamp');
  const signin = byClass(app, 'signin');
  assert.ok(signin, 'no GitHub sign-in: the sign-in screen, whatever the site keeps in localStorage');
  assert.deepEqual(all(signin).filter((el) => el.tag === 'a' || el.tag === 'input').map((el) => el.attrs.type), ['text', 'password', 'text'], 'the GitHub form and no link');
  assert.doesNotMatch(text(signin), /site account/);
});

// A site built by an engine before 1.26 has neither `pluginOptions` nor a `css`
// on its screens in api/site.json, and its admin may be newer than its last
// build. The admin reads both on every open, from the object it also hands the
// screen as ctx.siteInfo — so take them away there and open the screen again.
test('an api/site.json from before 1.26 still opens its screens: options {}, no stylesheet', async () => {
  const siteInfo = globalThis.opsSiteInfo;
  const { pluginOptions, adminScreens } = siteInfo;
  delete siteInfo.pluginOptions;
  siteInfo.adminScreens = adminScreens.map(({ css, ...screen }) => screen);
  head.children = [];

  assert.equal((await open('#/ops/old', 'ops-screen')).attrs['data-options'], '{}');
  assert.equal((await open('#/stamp')).attrs['data-note'], undefined, 'no options: the screen falls back to its own defaults');
  assert.deepEqual(stylesheets(), []);

  Object.assign(siteInfo, { pluginOptions, adminScreens });
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
