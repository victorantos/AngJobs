import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { adminScreens, adminOptions, clientAssets } from '../lib/plugins.js';

// A plugin folder on disk, since clientAssets checks that declared files exist.
function pluginDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-admin-'));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}

const withAdmin = (dir) => ({
  name: 'ops', dir, options: {},
  manifest: { admin: { js: 'admin.js', screens: [{ id: 'ops', label: 'Operations' }] } },
});


/** Just enough of an element for h() and replaceChildren(), with its tree inspectable. */
function fakeElement(tag) {
  const el = { tag, attrs: {}, children: [],
    setAttribute(k, v) { el.attrs[k] = v; }, addEventListener() {},
    append(...c) { el.children.push(...c); }, replaceChildren(...c) { el.children = c; } };
  return el;
}
const tags = (el) => (typeof el === 'object' && el ? [el.tag, ...el.children.flatMap(tags)] : []);

/** Load backend-data.js with just enough browser to import cleanly. */
async function loadBackendData(store) {
  globalThis.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  globalThis.document = { createElement: (tag) => fakeElement(tag) };
  return import(`../admin/js/backend-data.js?t=${Math.random()}`);
}

test('a plugin can declare an admin screen', () => {
  const screens = adminScreens([withAdmin('/nowhere')]);
  assert.deepEqual(screens, [
    { plugin: 'ops', module: '/plugins/ops/admin.js', id: 'ops', label: 'Operations' },
  ]);
});

test('plugins without an admin block contribute nothing', () => {
  assert.deepEqual(adminScreens([{ name: 'search', dir: '/nowhere', manifest: {}, options: {} }]), []);
  assert.deepEqual(adminScreens([{ name: 'x', dir: '/nowhere', manifest: { admin: { js: 'admin.js' } }, options: {} }]), []);
});

test('a screen missing id or label fails the build, naming the plugin', () => {
  const bad = { name: 'ops', dir: '/nowhere', options: {},
    manifest: { admin: { js: 'admin.js', screens: [{ label: 'No id' }] } } };
  assert.throws(() => adminScreens([bad]), /plugins\/ops\/plugin\.json/);
});

// A screen is handed its plugin's resolved options (ctx.options). The admin
// reads them from api/site.json, which is public — so only the plugins that
// have a screen are listed there, and a build-only plugin's options stay out.
test('the options of plugins with admin screens are published for the admin, and no others', () => {
  const ops = { ...withAdmin('/nowhere'), options: { service: 'ops', pageSize: 50 } };
  const buildOnly = { name: 'deploy', dir: '/nowhere', manifest: {}, options: { target: 'x' } };
  const noScreens = { name: 'half', dir: '/nowhere', manifest: { admin: { js: 'admin.js' } }, options: { a: 1 } };
  assert.deepEqual(adminOptions([buildOnly, ops, noScreens]), { ops: { service: 'ops', pageSize: 50 } });
  assert.deepEqual(adminOptions([buildOnly]), {});
});

test('the admin module is published but never injected into the site', () => {
  const dir = pluginDir({ 'admin.js': 'export default {}', 'client.js': '// site' });
  const plugin = { name: 'ops', dir, options: {},
    manifest: { admin: { js: 'admin.js' }, client: { js: 'client.js' } } };

  const { copies, head, body } = clientAssets([plugin]);
  assert.ok(copies.some((c) => c.to === 'plugins/ops/admin.js'), 'admin.js is copied to dist');
  // The admin imports it on demand; a visitor to the published site must not.
  assert.doesNotMatch(body, /admin\.js/);
  assert.doesNotMatch(head, /admin\.js/);
  assert.match(body, /plugins\/ops\/client\.js/);
});

test('a declared admin file that does not exist fails the build', () => {
  const dir = pluginDir({});
  const plugin = { name: 'ops', dir, options: {}, manifest: { admin: { js: 'admin.js' } } };
  assert.throws(() => clientAssets([plugin]), /declares admin js "admin\.js" but the file doesn't exist/);
});

// --- a stylesheet and sibling modules for a screen ---------------------------
// "admin": { "js", "css", "files": [...] }. Without the css slot a screen
// styled itself with inline styles (refused under a strict admin CSP) or a file
// smuggled through static/; without "files" a screen was one module however
// large, because nothing else in the plugin folder is published.

test('a declared admin stylesheet is listed with each of the plugin’s screens', () => {
  const plugin = { name: 'ops', dir: '/nowhere', options: {},
    manifest: { admin: { js: 'admin.js', css: 'admin.css', screens: [{ id: 'ops', label: 'Operations' }, { id: 'ops-log', label: 'Log' }] } } };
  assert.deepEqual(adminScreens([plugin]).map((s) => s.css), ['/plugins/ops/admin.css', '/plugins/ops/admin.css']);
  assert.ok(!('css' in adminScreens([withAdmin('/nowhere')])[0]), 'no css declared, no css key');
});

test('the admin stylesheet and extra module files are published beside the module, and injected nowhere', () => {
  const dir = pluginDir({ 'admin.js': 'export default {}', 'admin.css': '.ops{}', 'tabs.js': 'export const tabs = []', 'client.js': '// site' });
  const plugin = { name: 'ops', dir, options: {},
    manifest: { admin: { js: 'admin.js', css: 'admin.css', files: ['tabs.js'] }, client: { js: 'client.js' } } };

  const { copies, head, body } = clientAssets([plugin]);
  assert.deepEqual(copies.map((c) => c.to), ['plugins/ops/client.js', 'plugins/ops/admin.js', 'plugins/ops/admin.css', 'plugins/ops/tabs.js']);
  assert.doesNotMatch(head + body, /admin\.css|tabs\.js/, 'a visitor to the published site loads neither');
});

test('a declared admin stylesheet or extra file that does not exist fails the build', () => {
  const dir = pluginDir({ 'admin.js': 'export default {}' });
  const withCss = { name: 'ops', dir, options: {}, manifest: { admin: { js: 'admin.js', css: 'admin.css' } } };
  const withFile = { name: 'ops', dir, options: {}, manifest: { admin: { js: 'admin.js', files: ['tabs.js'] } } };
  assert.throws(() => clientAssets([withCss]), /plugins\/ops\/plugin\.json.*declares admin css "admin\.css" but the file doesn't exist/s);
  assert.throws(() => clientAssets([withFile]), /declares admin file "tabs\.js" but the file doesn't exist/);
});

test('admin.files may be one string, and a file may sit in a subfolder', () => {
  const dir = pluginDir({ 'admin.js': 'export default {}' });
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib', 'table.js'), 'export const table = []');
  const plugin = { name: 'ops', dir, options: {}, manifest: { admin: { js: 'admin.js', files: 'lib/table.js' } } };
  assert.deepEqual(clientAssets([plugin]).copies.map((c) => [path.relative(dir, c.from), c.to]), [['admin.js', 'plugins/ops/admin.js'], [path.join('lib', 'table.js'), 'plugins/ops/lib/table.js']]);
});

// A stylesheet is linked through a screen entry, and options are published for
// a plugin that has screens. An admin block that never yields a screen — no
// "js", or no "screens" — still publishes what it declares, and nothing more.
test('an admin stylesheet without a screen is published, but listed nowhere and its options stay unpublished', () => {
  const dir = pluginDir({ 'admin.js': 'export default {}', 'admin.css': '.ops{}' });
  const plugin = (admin) => ({ name: 'ops', dir, options: { pageSize: 50 }, manifest: { admin } });
  for (const admin of [{ css: 'admin.css' }, { js: 'admin.js', css: 'admin.css' }, { css: 'admin.css', screens: [{ id: 'ops', label: 'Operations' }] }]) {
    const { copies, head, body } = clientAssets([plugin(admin)]);
    assert.ok(copies.some((c) => c.to === 'plugins/ops/admin.css'), 'published');
    assert.equal(head + body, '', 'injected nowhere');
    assert.deepEqual(adminScreens([plugin(admin)]), [], 'no screen, so no entry to carry the css');
    assert.deepEqual(adminOptions([plugin(admin)]), {});
  }
});

// "Subfolders are allowed" invites `"files": ["lib"]`. A folder passed the old
// existence check and the build then died copying it, with Node's own error
// (ENOTSUP or EISDIR on copyfile) instead of one that names the plugin and the fix.
test('an admin file entry that names a folder fails the build with the fix, not a raw copy error', () => {
  const dir = pluginDir({ 'admin.js': 'export default {}' });
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib', 'table.js'), 'export const table = []');
  const plugin = (admin) => ({ name: 'ops', dir, options: {}, manifest: { admin: { js: 'admin.js', ...admin } } });
  assert.throws(() => clientAssets([plugin({ files: ['lib'] })]), /plugins\/ops\/plugin\.json.*declares admin file "lib" but that is a folder — list each file in it/s);
  assert.throws(() => clientAssets([plugin({ css: 'lib' })]), /declares admin css "lib" but that is a folder/);
  assert.deepEqual(clientAssets([plugin({ files: ['lib/table.js'] })]).copies.map((c) => c.to), ['plugins/ops/admin.js', 'plugins/ops/lib/table.js']);
});

test('the shipped feedback and sales-analytics plugins declare their screens', () => {
  const read = (n) => JSON.parse(fs.readFileSync(new URL(`../plugins/${n}/plugin.json`, import.meta.url), 'utf8'));
  assert.deepEqual(read('feedback').admin.screens, [{ id: 'feedback', label: 'Feedback' }]);
  assert.deepEqual(read('sales-analytics').admin.screens, [{ id: 'insights', label: 'Insights' }]);
});

// --- apiFetch: the write half of the plugin API ---------------------------
// It is deliberately not a screen factory: a plugin gets a function that
// attaches the operator's credential, never the credential itself.

test('apiFetch resolves the named service and attaches the credential', async () => {
  const { apiFetch } = await loadBackendData({ 'plain.token': 'gho_abc' });
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response('{}', { status: 200 }); };

  await apiFetch({ services: { ops: 'https://ops.test' } }, '/applications', { service: 'ops' });
  assert.equal(calls[0].url, 'https://ops.test/applications');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer gho_abc');
});

test('apiFetch leaves Content-Type alone so FormData keeps its boundary', async () => {
  const { apiFetch } = await loadBackendData({ 'plain.token': 't' });
  let seen;
  globalThis.fetch = async (_url, init) => { seen = init; return new Response('{}', { status: 200 }); };

  await apiFetch({ services: { backend: 'https://b.test' } }, '/cv/', { method: 'POST', body: 'x' });
  assert.equal(seen.headers['Content-Type'], undefined);
  assert.equal(seen.method, 'POST');
});

test('apiFetch names an unset service instead of fetching undefined', async () => {
  const { apiFetch } = await loadBackendData({});
  await assert.rejects(() => apiFetch({ services: {} }, '/x', { service: 'ops' }), /No "ops" service is set/);
});

test('apiFetch turns a refused request into a readable error', async () => {
  const { apiFetch } = await loadBackendData({ 'plain.token': 't' });
  globalThis.fetch = async () => new Response('', { status: 403 });
  await assert.rejects(() => apiFetch({ services: { backend: 'https://b.test' } }, '/x'), /refused that request/);
});

// site.backendSession (tests/admin-site-session.test.js) puts the site's own
// session token between the two. A site that does not name a key gets none of
// it: whatever else its pages keep in localStorage is never read, let alone sent.
test('without site.backendSession the credential is the pasted token or the GitHub sign-in, as before', async () => {
  const store = { 'plain.token': 'gho_abc', authToken: 'a-site-session', token: 'another' };
  const read = [];
  const { apiFetch, dataScreen } = await loadBackendData(store);
  const getItem = globalThis.localStorage.getItem;
  globalThis.localStorage.getItem = (key) => { read.push(key); return getItem(key); };
  const sent = [];
  globalThis.fetch = async (_url, init) => { sent.push(init.headers.Authorization); return new Response('{}', { status: 200 }); };

  await apiFetch({ site: {}, services: { backend: 'https://b.test' } }, '/x');
  dataScreen({ site: {}, services: { backend: 'https://b.test' } }, { title: 'T', path: '/x', render: () => null });
  await new Promise((resolve) => setTimeout(resolve, 0));
  store['plain.backend.token'] = 'static';
  await apiFetch({ services: { backend: 'https://b.test' } }, '/x');
  assert.deepEqual(sent, ['Bearer gho_abc', 'Bearer gho_abc', 'Bearer static']);
  assert.deepEqual([...new Set(read)].sort(), ['plain.backend.token', 'plain.token'], 'only the admin’s own keys were read');
});

// --- an expired GitHub sign-in ----------------------------------------------
// A GitHub App's user tokens last about eight hours. When the backend refuses
// the GitHub sign-in, the admin asks GitHub whether that sign-in still works:
// if not, it signs out (back to the sign-in screen) instead of offering the
// backend-token form, which left the writer stuck until they signed out by hand.

/** A fetch that answers the backend with `backend` and GitHub with `github`. */
function fakeFetch(calls, { backend, github }) {
  return async (url) => {
    calls.push(String(url));
    return new Response('{}', { status: String(url).startsWith('https://api.github.com') ? github : backend });
  };
}
const signedOut = () => { const seen = []; globalThis.dispatchEvent = (e) => { seen.push(e.type); }; return seen; };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('apiFetch signs out when the backend refuses an expired GitHub sign-in', async () => {
  const store = { 'plain.token': 'ghu_old', 'plain.repo': 'o/r' };
  const { apiFetch } = await loadBackendData(store);
  const events = signedOut();
  const calls = [];
  globalThis.fetch = fakeFetch(calls, { backend: 401, github: 401 });

  await assert.rejects(() => apiFetch({ services: { backend: 'https://b.test' } }, '/x'), /GitHub sign-in has expired/);
  assert.deepEqual(events, ['plain:signed-out']);
  assert.equal(store['plain.token'], undefined, 'the dead token is dropped');
  assert.ok(calls.includes('https://api.github.com/repos/o/r'));
});

test('dataScreen goes back to sign-in, not the token form, when the GitHub sign-in expired', async () => {
  const { dataScreen } = await loadBackendData({ 'plain.token': 'ghu_old', 'plain.repo': 'o/r' });
  const events = signedOut();
  globalThis.fetch = fakeFetch([], { backend: 401, github: 401 });

  const screen = dataScreen({ services: { backend: 'https://b.test' } }, { title: 'Feedback', path: '/x', render: () => null });
  await tick(); await tick();
  assert.deepEqual(events, ['plain:signed-out']);
  assert.ok(!tags(screen).includes('form'), 'no backend-token form');
});

test('dataScreen still asks for a backend token when GitHub accepts the sign-in', async () => {
  const { dataScreen } = await loadBackendData({ 'plain.token': 'ghu_live', 'plain.repo': 'o/r' });
  const events = signedOut();
  globalThis.fetch = fakeFetch([], { backend: 401, github: 200 });

  const screen = dataScreen({ services: { backend: 'https://b.test' } }, { title: 'Feedback', path: '/x', render: () => null });
  await tick(); await tick();
  assert.deepEqual(events, []);
  assert.ok(tags(screen).includes('form'), 'a static-token backend gets its token form');
});

test('a refused pasted backend token never touches the GitHub sign-in', async () => {
  const store = { 'plain.token': 'ghu_live', 'plain.repo': 'o/r', 'plain.backend.token': 'static' };
  const { apiFetch } = await loadBackendData(store);
  const events = signedOut();
  const calls = [];
  globalThis.fetch = fakeFetch(calls, { backend: 403, github: 401 });

  await assert.rejects(() => apiFetch({ services: { backend: 'https://b.test' } }, '/x'), /refused that request/);
  assert.deepEqual(calls, ['https://b.test/x']);
  assert.deepEqual(events, []);
  assert.equal(store['plain.token'], 'ghu_live');
});

// --- what the backend said ----------------------------------------------------
// A refusal used to be flattened into one sentence, and a 401 and a 403 looked
// the same. A backend that knows who you are and still says no (403: "only the
// site owner can do this") had no way to say so through a plugin screen, and
// dataScreen answered it with a form asking for a token that would not help.

/** A fetch that answers the backend with a given status and body, and GitHub with `github`. */
const answering = (status, body, github = 200) => async (url) => (String(url).startsWith('https://api.github.com')
  ? new Response('{}', { status: github }) : new Response(body, { status }));
const refused = async (apiFetch) => apiFetch({ services: { backend: 'https://b.test' } }, '/x').then(() => null, (error) => error);
const text = (el) => (typeof el === 'string' ? el : el.children.map(text).join(' '));

test('apiFetch throws the backend’s own message on a 401 or 403, with the status on the error', async () => {
  const { apiFetch } = await loadBackendData({ 'plain.token': 'ghu_live', 'plain.repo': 'o/r' });
  signedOut();
  const cases = [
    [403, '{"error":"Only the site owner can send a campaign."}', 'Only the site owner can send a campaign.'],
    [403, '{"type":"about:blank","title":"Forbidden","detail":"This sign-in has no admin role."}', 'This sign-in has no admin role.'],
    [403, '{"errors":["no"],"message":"Only the owner can do that."}', 'Only the owner can do that.'],
    [403, '{"error":"Forbidden","message":"Your role is read-only."}', 'Your role is read-only.'],
    [401, '{"error":{"code":7},"detail":"This token was revoked."}', 'This token was revoked.'],
    [403, '"Not yours."', 'Not yours.'],
    [403, 'Admins only.\n', 'Admins only.'],
  ];
  for (const [status, body, message] of cases) {
    globalThis.fetch = answering(status, body);
    const error = await refused(apiFetch);
    assert.equal(error.message, message);
    assert.equal(error.status, status);
  }
});

test('apiFetch keeps its own sentence when the body says nothing usable', async () => {
  const { apiFetch } = await loadBackendData({ 'plain.token': 'ghu_live', 'plain.repo': 'o/r' });
  signedOut();
  for (const body of ['', '{}', '{"error":{"code":7}}', '<html><body>403 Forbidden</body></html>', 'x'.repeat(201), 'null', '[1]', '""', '{"error":"  "}']) {
    globalThis.fetch = answering(403, body);
    const error = await refused(apiFetch);
    assert.match(error.message, /refused that request/, `body: ${body.slice(0, 20)}`);
    assert.equal(error.status, 403);
  }
});

// "Forbidden" and "Unauthorized" are what a framework sends when the backend's
// author wrote nothing (Express res.sendStatus(403), an ASP.NET problem document
// with only a title). They repeat the status; they are not an explanation, and
// one word must not replace the sentence that tells the operator what to do.
test('a body that only repeats the status phrase is not the backend’s own words', async () => {
  const { apiFetch } = await loadBackendData({ 'plain.token': 'ghu_live', 'plain.repo': 'o/r' });
  signedOut();
  const cases = [[403, 'Forbidden'], [403, 'forbidden\n'], [403, '"Forbidden"'], [403, '{"type":"about:blank","title":"Forbidden","status":403}'],
    [401, 'Unauthorized'], [401, '{"title":"Unauthorized"}'], [401, '{"error":"UNAUTHORIZED","message":"Unauthorized"}']];
  for (const [status, body] of cases) {
    globalThis.fetch = answering(status, body);
    const error = await refused(apiFetch);
    assert.match(error.message, /refused that request/, `body: ${body}`);
    assert.equal(error.status, status);
  }
});

test('an expired GitHub sign-in still wins over whatever the backend said', async () => {
  const { apiFetch } = await loadBackendData({ 'plain.token': 'ghu_old', 'plain.repo': 'o/r' });
  const events = signedOut();
  globalThis.fetch = answering(401, '{"error":"Bad credentials"}', 401);
  const error = await refused(apiFetch);
  assert.match(error.message, /GitHub sign-in has expired/);
  assert.equal(error.status, 401);
  assert.deepEqual(events, ['plain:signed-out']);
});

test('dataScreen shows a 403 that says why, instead of asking for a token', async () => {
  const { dataScreen } = await loadBackendData({ 'plain.token': 'ghu_live', 'plain.repo': 'o/r' });
  const events = signedOut();
  globalThis.fetch = answering(403, '{"error":"Only the site owner can see outreach."}');

  const screen = dataScreen({ services: { backend: 'https://b.test' } }, { title: 'Outreach', path: '/x', hint: 'Paste a token.', render: () => null });
  await tick(); await tick();
  assert.ok(!tags(screen).includes('form'), 'no backend-token form');
  assert.match(text(screen), /Only the site owner can see outreach\./);
  assert.match(text(screen), /Refresh.*Change token/, 'the token form is still one click away');
  assert.deepEqual(events, []);
});

test('dataScreen still asks for a token on a bare 403, and on a 401 whatever it says', async () => {
  for (const [status, body] of [[403, ''], [403, '{}'], [403, 'Forbidden'], [403, '{"title":"Forbidden","status":403}'], [401, '{"error":"Unauthorized"}'], [401, '{"error":"This token was revoked."}']]) {
    const { dataScreen } = await loadBackendData({ 'plain.token': 'ghu_live', 'plain.repo': 'o/r' });
    signedOut();
    globalThis.fetch = answering(status, body);
    const screen = dataScreen({ services: { backend: 'https://b.test' } }, { title: 'Feedback', path: '/x', hint: 'Paste the token from your backend’s settings.', render: () => null });
    await tick(); await tick();
    assert.ok(tags(screen).includes('form'), `${status} ${body}: the token form, as before`);
    assert.match(text(screen), /Paste the token from your backend’s settings\./, 'with the screen’s hint');
  }
});

test('dataScreen goes back to sign-in on a 403 that says why, when the GitHub sign-in expired', async () => {
  const { dataScreen } = await loadBackendData({ 'plain.token': 'ghu_old', 'plain.repo': 'o/r' });
  const events = signedOut();
  globalThis.fetch = answering(403, '{"error":"GitHub did not accept this sign-in."}', 401);
  const screen = dataScreen({ services: { backend: 'https://b.test' } }, { title: 'Feedback', path: '/x', render: () => null });
  await tick(); await tick();
  assert.deepEqual(events, ['plain:signed-out']);
  assert.doesNotMatch(text(screen), /did not accept/);
});
