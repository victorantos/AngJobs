// tests/outreach.test.js — the built-in Outreach plugin (plugins/outreach).
//
// The house pattern for an admin screen (tests/plugin-admin.test.js): a fake
// DOM and a fake fetch, no network. The screen is opened the way the admin
// opens it — the admin's own h(), dataScreen() and apiFetch() — against two
// fake backends that answer in the recorded shapes of the two real ones
// (tests/fixtures/outreach/): the Tuneping API (routes under /v1, an `error`
// on every refusal, `languages` beside its templates) and the Tapelark backend
// (a bare 401 and 404, no `languages`, a `preview` link on every contact,
// timestamps with seven fraction digits). The plugin has to work unchanged
// against both.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../build.js';
import { ENGINE_DIRS } from '../tools/engine-manifest.js';
import { nextSteps, languagesOf, templateKeys, parseImport, settings, route, href, hasFeature, autoRefresh, inTurn, contactChanges, campaignBody, errorMessage, contactRef, clip } from '../plugins/outreach/lib/core.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.join(here, '..', 'plugins', 'outreach');
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'outreach', `${name}.json`), 'utf8'));
const BACKENDS = ['tuneping', 'tapelark'];

// --- just enough of a browser -------------------------------------------------

const page = { activeElement: null, visibilityState: 'visible' };
/** An element for h(): attributes, children, listeners, and the few properties the screen reads back (value, checked, hidden, disabled). */
function fakeElement(tag) {
  let value;
  const el = { tag, attrs: {}, children: [], listeners: {}, parent: null, connected: false, checked: false, hidden: false, disabled: false,
    setAttribute(k, v) { el.attrs[k] = String(v); if (k === 'value') value = String(v); if (k === 'checked') el.checked = true; if (k === 'hidden') el.hidden = true; },
    addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
    append(...c) { for (const x of c) if (x && typeof x === 'object') x.parent = el; el.children.push(...c); },
    replaceChildren(...c) { el.children = []; if (tag === 'select') value = undefined; el.append(...c); },
    focus(how) { page.activeElement = el; el.focused = how || {}; }, // `focused`: the options of the last focus() (preventScroll)
    get isConnected() { for (let x = el; x; x = x.parent) if (x.connected) return true; return false; },
    // A select answers with its chosen option, like the real one: the option marked selected, else the first.
    get value() {
      if (value !== undefined) return value;
      if (tag !== 'select') return '';
      const options = all(el).filter((o) => o.tag === 'option');
      return (options.find((o) => 'selected' in o.attrs) || options[0])?.attrs.value ?? '';
    },
    set value(v) { value = String(v); } };
  return el;
}
const all = (el) => (el && typeof el === 'object' ? [el, ...el.children.flatMap(all)] : []);
const text = (el) => (typeof el === 'string' ? el : el && typeof el === 'object' ? el.children.map(text).join('') : '');
const hasClass = (el, name) => (el.attrs.class || '').split(' ').includes(name);
const byClass = (root, name) => all(root).filter((el) => hasClass(el, name));
const byTag = (root, tag) => all(root).filter((el) => el.tag === tag);
const buttons = (root, label) => byTag(root, 'button').filter((el) => text(el) === label);
const links = (root, label) => byTag(root, 'a').filter((el) => text(el) === label);
/** The control under the label that starts with `label`. */
const control = (root, label) => all(byTag(root, 'label').find((el) => text(el).startsWith(label))).find((el) => ['input', 'select', 'textarea'].includes(el.tag));
const tick = (root, label) => byTag(root, 'label').find((el) => text(el) === label).children.find((el) => el.tag === 'input');
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
const fire = async (el, type, event = {}) => { for (const fn of el.listeners[type] || []) await fn({ target: el, preventDefault() {}, ...event }); await settle(); };
const click = (el) => fire(el, 'click');
const submit = (form) => fire(form, 'submit');
/** The rows of a table as lists of cell text, without the fold-out lines. */
const rowsOf = (table) => byTag(table, 'tr').filter((tr) => !hasClass(tr, 'outreach-detail') && tr.children.some((c) => c.tag === 'td')).map((tr) => tr.children.map((td) => text(td)));

const store = {};
globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { createElement: fakeElement, get activeElement() { return page.activeElement; }, get visibilityState() { return page.visibilityState; } };
globalThis.location = { host: 'www.example.test', hash: '' };
// The address moves without the admin hearing of it: no hashchange, so the screen is not opened again.
const pushed = [];
globalThis.history = { pushState(data, unused, hash) { pushed.push(hash); location.hash = hash; } };
// The auto-refresh asks for an interval; the tests hold it and beat it by hand.
const intervals = [];
globalThis.setInterval = (fn, ms) => { const timer = { fn, ms, cleared: false }; intervals.push(timer); return timer; };
globalThis.clearInterval = (timer) => { if (timer) timer.cleared = true; };
const running = () => intervals.filter((t) => !t.cleared);

// The admin's own modules — what a screen is really handed.
store['plain.backend.token'] = 'owner-token'; // a pasted backend token: sent instead of the GitHub sign-in, and GitHub is never asked
const { h } = await import('../admin/js/ui.js');
const { dataScreen, apiFetch } = await import('../admin/js/backend-data.js');

/** A backend that answers every route of the contract from one fixture, and writes down what it was asked. */
function backend(name) {
  const data = fixture(name);
  const requests = [];
  const json = (body, status = 200) => new Response(body == null ? null : JSON.stringify(body), { status, headers: body == null ? {} : { 'Content-Type': 'application/json' } });
  const custom = [];
  const routes = [
    ['GET', /^\/outreach\/summary$/, () => json(data.summary)],
    ['GET', /^\/outreach\/events\?limit=30$/, () => json(data.events)],
    ['GET', /^\/outreach\/contacts\?/, () => json(data.contacts)],
    ['POST', /^\/outreach\/contacts$/, (m, body) => json({ created: body.contacts.length, updated: 0, held: [], skipped: [] })],
    ['POST', /^\/outreach\/contacts\/delete$/, (m, body) => json({ deleted: body.ids.length })],
    ['POST', /^\/outreach\/contacts\/[^/]+$/, () => json(null, 204)],
    ['GET', /^\/outreach\/campaigns$/, () => json(data.campaigns)],
    ['POST', /^\/outreach\/campaigns$/, (m, body) => json(body.dryRun ? data.dryRun : data.created)],
    ['GET', /^\/outreach\/campaigns\/([^/]+)$/, (m) => (String(data.campaign.campaign.id) === m[1] ? json(data.campaign) : json(data.notFound.body, 404))],
    ['POST', /^\/outreach\/campaigns\/[^/]+\/(start|pause|cancel|limit)$/, () => json(null, 204)],
    ['GET', /^\/outreach\/templates$/, () => json(data.templates)],
    ['POST', /^\/outreach\/preview$/, () => json(data.preview)],
    ['POST', /^\/outreach\/test$/, () => json(data.test)],
    ['GET', /^\/outreach\/suppressions\?/, () => json(data.suppressions)],
    ['POST', /^\/outreach\/suppressions$/, (m, body) => json({ added: body.emails.length })],
    ['POST', /^\/outreach\/suppressions\/delete$/, (m, body) => json({ removed: body.emails.length })],
  ];
  const fetch = async (url, init = {}) => {
    assert.ok(String(url).startsWith(`${data.base}/outreach/`), `only the backend's outreach routes are called, not ${url}`);
    const request = { method: init.method || 'GET', path: String(url).slice(data.base.length), body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers || {} };
    requests.push(request);
    if (request.headers.Authorization !== 'Bearer owner-token') return json(data.unauthorized.body, 401);
    if (request.method === 'POST') assert.equal(request.headers['Content-Type'], 'application/json', 'every write is JSON');
    for (const [method, pattern, answer] of [...custom, ...routes]) {
      const hit = method === request.method && request.path.match(pattern);
      if (hit) return answer(hit, request.body);
    }
    return json(data.notFound.body, 404);
  };
  return { data, requests, fetch, json,
    /** Answer one route differently from here on. */
    on(method, pattern, answer) { custom.unshift([method, pattern, answer]); },
    /** What was asked since the last call of this, as "METHOD path" (+ the body of a write). */
    asked() { return requests.splice(0).map((r) => (r.body === undefined ? `${r.method} ${r.path}` : [`${r.method} ${r.path}`, r.body])); } };
}

let loads = 0;
/**
 * A site with the plugin enabled against `be`. open(path) is what the admin
 * does on every change of the address: call the screen with ctx.path, show
 * what it returns. One module instance per site, as in one page load.
 */
async function site(be, options = {}) {
  const plugin = (await import(`../plugins/outreach/admin.js?load=${++loads}`)).default;
  for (const key of Object.keys(store)) if (key.includes('.outreach.')) delete store[key]; // a new browser: no remembered tab or test address
  const siteInfo = { site: { title: be.data.title }, services: { backend: be.data.base }, pluginOptions: { outreach: { ...manifest.options, ...options } } };
  const s = { toasts: [], confirms: [], answers: [], screen: null,
    async open(...segments) {
      globalThis.fetch = be.fetch;
      if (s.screen) s.screen.connected = false; // the admin replaces the element
      s.screen = plugin.screens.outreach({ h, siteInfo, path: segments.map(String), options: siteInfo.pluginOptions.outreach,
        toast: (message, kind = 'info') => { s.toasts.push(`${kind}: ${message}`); },
        confirm: async (message, how = {}) => { s.confirms.push([message, how]); return s.answers.length ? s.answers.shift() : true; },
        askText: async () => null,
        dataScreen: (spec) => dataScreen(siteInfo, spec),
        apiFetch: (p, init) => apiFetch(siteInfo, p, init) });
      s.screen.connected = true;
      await settle();
      return s.root();
    },
    root: () => byClass(s.screen, 'outreach')[0],
    panel: () => all(s.screen).find((el) => el.attrs.role === 'tabpanel'),
    problem: () => text(byClass(s.screen, 'outreach-problem')[0]) };
  return s;
}

// --- the build ------------------------------------------------------------------

test('the manifest, the stylesheet and every module are published for the admin, and nothing reaches a visitor’s page', async () => {
  const root = path.join(here, '.tmp-outreach');
  fs.rmSync(root, { recursive: true, force: true });
  fs.cpSync(path.join(here, 'fixtures', 'site'), root, { recursive: true });
  fs.cpSync(pluginDir, path.join(root, 'plugins', 'outreach'), { recursive: true });
  const config = JSON.parse(fs.readFileSync(path.join(root, 'site.config.json'), 'utf8'));
  config.plugins = [...config.plugins, 'outreach'];
  config.pluginOptions = { ...config.pluginOptions, outreach: { outletLabel: 'School', features: { preview: true } } };
  fs.writeFileSync(path.join(root, 'site.config.json'), JSON.stringify(config));
  const dist = path.join(root, 'dist');
  await build({ root, outDir: dist, quiet: true });

  const published = fs.readdirSync(path.join(dist, 'plugins', 'outreach'), { recursive: true }).filter((f) => fs.statSync(path.join(dist, 'plugins', 'outreach', f)).isFile()).map((f) => f.split(path.sep).join('/')).sort();
  assert.deepEqual(published, ['admin.css', 'admin.js', ...manifest.admin.files].sort(), 'exactly what the manifest declares: not the README, not plugin.json');

  const info = JSON.parse(fs.readFileSync(path.join(dist, 'api', 'site.json'), 'utf8'));
  const [entry] = info.adminScreens.filter((s) => s.plugin === 'outreach');
  assert.deepEqual([entry.id, entry.label], ['outreach', 'Outreach'], 'one sidebar link');
  assert.match(entry.module, /^\/plugins\/outreach\/admin\.js\?v=[0-9a-f]{8}$/);
  assert.match(entry.css, /^\/plugins\/outreach\/admin\.css\?v=[0-9a-f]{8}$/);
  assert.deepEqual(info.pluginOptions.outreach, { ...manifest.options, outletLabel: 'School', features: { preview: true } }, 'the screen gets the manifest defaults under the site’s options');
  const module = fs.readFileSync(path.join(dist, 'plugins', 'outreach', 'admin.js'), 'utf8');
  assert.match(module, /from '\.\/lib\/core\.js\?v=[0-9a-f]{8}'/, 'its relative imports carry the build’s stamp');

  const pages = fs.readdirSync(dist, { recursive: true }).filter((f) => String(f).endsWith('.html') && !String(f).startsWith('admin'));
  assert.ok(pages.length > 3);
  for (const file of pages) assert.doesNotMatch(fs.readFileSync(path.join(dist, file), 'utf8'), /plugins\/outreach/, `${file} loads nothing of the plugin`);
  fs.rmSync(root, { recursive: true, force: true });
});

test('it ships as a built-in that is never on by default, in files that all are declared', () => {
  assert.equal(manifest.version, '2.0.0', 'above the site-local copies (1.0.0), so their admins offer the update');
  assert.match(manifest.note, /backend/);
  assert.ok(ENGINE_DIRS.includes('plugins/outreach'), 'engine-owned');
  const defaults = JSON.parse(fs.readFileSync(path.join(here, '..', 'config.defaults.json'), 'utf8'));
  assert.ok(!defaults.plugins.includes('outreach'), 'a site turns it on itself');
  assert.ok(fs.readFileSync(path.join(here, '..', 'admin', 'js', 'backend.js'), 'utf8').includes('outreach:'), 'the Backend screen lists it as a consumer of services.backend');

  // Only declared files are published, so an import of an undeclared file would break in a built site and nowhere else.
  const sources = ['admin.js', ...manifest.admin.files];
  assert.deepEqual(fs.readdirSync(path.join(pluginDir, 'lib')).map((f) => `lib/${f}`).sort(), [...manifest.admin.files].sort());
  for (const file of sources) {
    const source = fs.readFileSync(path.join(pluginDir, file), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, ''); // without its comments, which may name what is not used
    for (const [, specifier] of source.matchAll(/from '(\.[^']+)'/g)) {
      assert.ok(sources.includes(path.posix.join(path.posix.dirname(file), specifier)), `${file} imports ${specifier}, which the manifest publishes`);
    }
    // A strict admin CSP (style-src 'self') refuses a style attribute and a <style> element; alert/confirm/prompt are the admin's dialogs now.
    assert.doesNotMatch(code, /style:|'style'|h\('style'|\.style\./, `${file} sets no inline style`);
    assert.doesNotMatch(code, /\b(alert|prompt)\(|[^.\w]confirm\(/, `${file} uses the admin's toast and dialogs`);
    assert.doesNotMatch(source, new RegExp(['tuneping', 'tapelark', 'dear.?website', 'codo' + 'rex'].join('|'), 'i'), `${file} names no site: what differs between sites is an option`);
    assert.ok(source.split('\n').length <= 500, `${file} keeps to the size the engine asks of its own files`);
  }
  for (const selector of fs.readFileSync(path.join(pluginDir, 'admin.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@[^{]+\{/g, '').match(/[^{}]+(?=\{)/g).flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean)) {
    assert.match(selector, /^\.outreach|^\.cards:has\(\.outreach\)/, `"${selector}" is scoped to this screen: the sheet stays linked on the admin's other screens`);
  }
});

// --- options, routes -------------------------------------------------------------

test('options: every default works with no pluginOptions at all, and nothing names a site', () => {
  const none = settings({}, { site: { title: 'Example' } }, 'www.example.org');
  assert.deepEqual(none, { service: 'backend', prefix: 'www.example.org', product: 'Example', outlet: 'Outlet', outletLower: 'outlet', defaultTags: '', defaultExcludeTags: '',
    dailyLimit: 40, importBatch: 1000, testPlaceholder: 'you@example.org', templatesHint: '', csvColumns: {}, features: {}, paths: { preview: '/outreach/preview', test: '/outreach/test' } });
  assert.deepEqual(settings(manifest.options, { site: { title: 'Example' } }, 'www.example.org'), none, 'the manifest’s defaults are the same defaults');
  const set = settings({ service: 'mail', storagePrefix: 'tuneping', outletLabel: 'School', defaultTags: ['wave-1', 'uk'], defaultExcludeTags: 'outlet-second', defaultDailyLimit: 100,
    testPlaceholder: 'me@school.example', templatesHint: 'Templates live in backend/Templates.', importBatch: 200, paths: { preview: '/outreach/templates/preview' } }, {}, 'localhost:4000');
  assert.deepEqual([set.service, set.prefix, set.outlet, set.outletLower, set.defaultTags, set.defaultExcludeTags, set.dailyLimit, set.importBatch, set.testPlaceholder],
    ['mail', 'tuneping', 'School', 'school', 'wave-1, uk', 'outlet-second', 100, 200, 'me@school.example']);
  assert.deepEqual(set.paths, { preview: '/outreach/templates/preview', test: '/outreach/test' });
  assert.equal(settings({ defaultDailyLimit: 0, importBatch: 99999 }, {}, '').dailyLimit, 40, 'a limit outside 1–5,000 falls back');
  assert.equal(settings(undefined, undefined, 'localhost:4000').testPlaceholder, 'you@example.com');
});

test('deep links: the address decides the tab, the remembered tab is only the fallback', () => {
  assert.deepEqual(route([], ''), { tab: 'overview', rest: [] });
  assert.deepEqual(route([], 'templates'), { tab: 'templates', rest: [] });
  assert.deepEqual(route(['contacts'], 'templates'), { tab: 'contacts', rest: [] });
  assert.deepEqual(route(['campaigns', '42'], 'templates'), { tab: 'campaigns', rest: ['42'] });
  assert.deepEqual(route(['do-not-contact'], ''), { tab: 'do-not-contact', rest: [] });
  assert.deepEqual(route([], 'suppressions'), { tab: 'do-not-contact', rest: [] }, 'the tab id a site-local copy remembered');
  assert.deepEqual(route(['nonsense'], 'contacts'), { tab: 'contacts', rest: [] });
  assert.equal(href('campaigns', 42), '#/outreach/campaigns/42');
  assert.equal(href('templates', 'press / tech', 'de', null), '#/outreach/templates/press%20%2F%20tech/de', 'one encoded segment each, as the admin decodes them');
});

// --- the five tabs, against both backends -------------------------------------------

for (const name of BACKENDS) {
  test(`${name}: the screen opens on the Overview with real tablist semantics`, async () => {
    const be = backend(name);
    const s = await site(be);
    const root = await s.open();
    assert.equal(text(byTag(s.screen, 'h1')[0]), 'Outreach');
    assert.deepEqual(be.asked(), ['GET /outreach/summary', 'GET /outreach/events?limit=30'], 'the summary through dataScreen, then what bounced');
    assert.equal(be.requests.length, 0);

    const [tablist] = all(root).filter((el) => el.attrs.role === 'tablist');
    const tabs = tablist.children;
    assert.deepEqual(tabs.map((t) => [text(t), t.attrs.role, t.attrs.href, t.attrs['aria-selected'], t.attrs.tabindex]), [
      ['Overview', 'tab', '#/outreach/overview', 'true', '0'], ['Contacts', 'tab', '#/outreach/contacts', 'false', '-1'], ['Campaigns', 'tab', '#/outreach/campaigns', 'false', '-1'],
      ['Templates', 'tab', '#/outreach/templates', 'false', '-1'], ['Do not contact', 'tab', '#/outreach/do-not-contact', 'false', '-1']]);
    assert.equal(s.panel().attrs['aria-labelledby'], tabs[0].attrs.id);
    assert.ok(tabs.every((t) => t.attrs['aria-controls'] === s.panel().attrs.id));
    await fire(tablist, 'keydown', { target: tabs[0], key: 'ArrowLeft' });
    assert.equal(page.activeElement, tabs[4], 'arrow keys move between the tabs, round the ends');
    await fire(tablist, 'keydown', { target: tabs[4], key: 'Home' });
    assert.equal(page.activeElement, tabs[0]);

    const shown = text(s.panel());
    assert.match(shown, new RegExp(`Sends through Amazon SES as ${be.data.title} <hello@${name}\\.test>`));
    assert.match(shown, new RegExp(`${be.data.title} outreach, last 30 days: 6 of 229 emails bounced\\. A campaign pauses itself above 11 %\\.`), 'the product name is the site’s title, and the number explains itself in a printed line');
    assert.match(shown, /Whole mail account, last 14 days: 700 sent, bounces 1\.1 %, complaints 0\.14 %/, 'the account rows count `bounces` and `complaints`, the outreach rows `bounced` and `complained`');
    const [own, account, campaigns, events] = byClass(s.panel(), 'outreach-table');
    assert.deepEqual(rowsOf(own), [['2026-11-30', '12', '0', '0', '0.0 %'], ['2026-11-27', '40', '1', '0', '2.5 %']]);
    assert.deepEqual(rowsOf(account), [['2026-11-30', '290', '2', '1', '0.7 %'], ['2026-11-27', '410', '6', '0', '1.5 %']]);
    assert.deepEqual(rowsOf(campaigns).map((r) => [r[0], r[1], r[9], r[10]]), [
      ['Wave 3: stations', 'draft', '0/40 Change', 'StartCancel campaign'], ['Wave 2: press', 'sending', '12/40 Change', 'PauseCancel campaign'],
      ['Follow-up: developers', 'paused1 complaint (the limit is 1).', '0/40 Change', 'ResumeCancel campaign'], ['Wave 1: radio apps', 'done', '0/40', ''], ['Test wave', 'cancelled', '0/40', '']],
    'only the buttons a campaign’s status allows');
    assert.deepEqual(rowsOf(events)[0], [new Date('2026-11-27T09:15:10Z').toLocaleString(), 'Bounce · Permanent/General', 'old@gone.example', 'Gone FM', 'smtp; 550 5.1.1 user unknown']);
    assert.equal(store['www.example.test.outreach.tab'], 'overview', 'the storage key comes from the host, not from a site’s name');
  });

  test(`${name}: Contacts lists, filters, and edits a contact with only what changed`, async () => {
    const be = backend(name);
    const s = await site(be);
    await s.open('contacts');
    const lists = name === 'tuneping' ? ['GET /outreach/templates'] : ['GET /outreach/templates']; // both: the template keys and languages for the forms
    assert.deepEqual(be.asked(), ['GET /outreach/summary', ...lists, 'GET /outreach/contacts?limit=200&offset=0']);
    const [table] = byClass(s.panel(), 'outreach-table');
    assert.deepEqual(rowsOf(table).map((r) => r[3].slice(0, 26)), ['jo@radiowave.exampleCovers', 'redaktion@funkhaus.example', 'ana@devnotes.example', 'old@gone.example']);
    assert.match(rowsOf(table)[1][5], /^holdno mail server for funkhaus\.example$/);
    assert.deepEqual(rowsOf(table).map((r) => r[6].replace(/Add site link|Site link/, '')), ['PreviewEditHoldRepliedStop', 'PreviewEditReleaseStop', 'PreviewEditRepliedStop', 'Edit'], 'only what the contact’s status allows');
    assert.equal(links(table, 'Preview')[0].attrs.href, `#/outreach/templates/${name === 'tuneping' ? 'press-tech' : 'press'}/en/41`, 'a deep link to that contact’s email');

    // The language list is the backend's, whichever way it says it.
    const languages = byTag(control(s.panel(), 'Language'), 'option').map((o) => o.attrs.value).filter(Boolean);
    assert.deepEqual(languages, name === 'tuneping' ? be.data.templates.languages : ['en', 'de', 'fr', 'ja']);

    control(s.panel(), 'Status').value = 'hold';
    control(s.panel(), 'Search').value = 'funk haus';
    await submit(byTag(s.panel(), 'form')[0]);
    assert.deepEqual(be.asked(), ['GET /outreach/contacts?status=hold&q=funk+haus&limit=200&offset=0']);

    await click(buttons(s.panel(), 'Edit')[0]);
    const form = byClass(s.panel(), 'outreach-small-form')[0];
    assert.equal(form.attrs['aria-label'], 'Edit jo@radiowave.example');
    assert.equal(control(form, 'First name').value, 'Jo');
    assert.equal(control(form, 'Tags').value, 'wave-3, uk');
    await submit(form);
    assert.deepEqual(be.asked(), [], 'nothing changed, nothing sent');
    assert.equal(s.toasts.pop(), 'info: Nothing was changed.');

    await click(buttons(s.panel(), 'Edit')[0]);
    const again = byClass(s.panel(), 'outreach-small-form')[0];
    control(again, 'First name').value = 'Joanna';
    control(again, 'Language').value = 'de';
    control(again, 'Tags').value = 'wave-3, UK, vip';
    control(again, 'Note').value = '';
    await submit(again);
    assert.deepEqual(be.asked(), [['POST /outreach/contacts/41', { firstName: 'Joanna', language: 'de', note: '', tags: ['wave-3', 'uk', 'vip'] }], 'GET /outreach/contacts?status=hold&q=funk+haus&limit=200&offset=0'],
      'a 204 is an answer; the list is read again');
    assert.equal(s.toasts.pop(), 'success: Saved jo@radiowave.example.');
    assert.equal(page.activeElement, buttons(s.panel(), 'Edit')[0], 'the focus is back on that contact’s Edit button, in the list drawn again');
  });

  test(`${name}: Campaigns checks who gets it, creates a draft and opens it`, async () => {
    const be = backend(name);
    const s = await site(be, { defaultTags: 'wave-1', defaultExcludeTags: 'outlet-second', outletLabel: 'School' });
    await s.open('campaigns');
    assert.deepEqual(be.asked(), ['GET /outreach/summary', 'GET /outreach/templates']);
    assert.equal(byClass(s.panel(), 'outreach-table').length, 1, 'the list, from the summary already loaded');
    const fixed = control(s.panel(), 'Send everyone this template');
    assert.deepEqual(byTag(fixed, 'option').map((o) => o.attrs.value), name === 'tuneping' ? ['', 'press-tech', 'radio-stations', 'follow-up'] : ['', 'press', 'club'], 'every template the backend has, none hardcoded');
    assert.ok(tick(s.panel(), 'Only one person per school').checked, 'the outlet’s name is the site’s');

    control(s.panel(), 'Name').value = ' Wave 4 ';
    tick(s.panel(), 'contacted').checked = true;
    tick(s.panel(), 'A').checked = true;
    tick(s.panel(), 'de').checked = true;
    control(s.panel(), 'At most this many a day').value = '25';
    const filter = { tags: ['wave-1'], excludeTags: ['outlet-second'], statuses: ['new', 'contacted'], templates: [], priorities: ['A'], languages: ['de'] };
    await click(buttons(s.panel(), 'Check who gets it')[0]);
    assert.deepEqual(be.asked(), [['POST /outreach/campaigns', { name: 'Wave 4', template: null, dailyLimit: 25, onePerOutlet: true, dryRun: true, filter }]]);
    assert.match(text(s.panel()), /2 contacts would be queued\. .* 1 · .* 1 — en 1 · de 1/);
    assert.match(text(s.panel()), /Left out: 1 on the do-not-contact list · 2 another contact at the same outlet/);

    be.on('GET', /^\/outreach\/campaigns\/8$/, () => be.json({ campaign: { ...be.data.summary.campaigns[0], id: 8, name: 'Wave 4', queued: 2 }, messages: [] }));
    const root = s.root();
    await click(buttons(s.panel(), 'Create draft')[0]);
    assert.deepEqual(be.asked(), [['POST /outreach/campaigns', { name: 'Wave 4', template: null, dailyLimit: 25, onePerOutlet: true, dryRun: false, filter }], 'GET /outreach/campaigns/8'],
      'on to the new draft, where Start is — in place: the summary is not asked again');
    assert.equal(s.toasts.pop(), 'success: Draft created with 2 emails. Send yourself a test from Templates, then start it here.');
    assert.equal(location.hash, '#/outreach/campaigns/8');
    assert.equal(s.root(), root, 'the screen was not opened again');
    assert.equal(text(byTag(s.panel(), 'h2')[0]), 'Wave 4');
    assert.deepEqual([page.activeElement, page.activeElement.attrs.tabindex], [s.panel(), '-1'], 'the button pressed is gone with the form: the new page takes the focus, not <body>');

    // A backend that refuses is quoted under the two buttons, where the answer would have been.
    await s.open('campaigns');
    be.on('POST', /^\/outreach\/campaigns$/, () => be.json({ error: 'Nobody matches that filter.' }, 400));
    control(s.panel(), 'Name').value = 'Nobody';
    await click(buttons(s.panel(), 'Check who gets it')[0]);
    assert.equal(text(all(s.panel()).find((el) => el.attrs.role === 'status' && el.tag === 'div')), 'Nobody matches that filter.');
    assert.equal(s.problem(), '');
  });

  test(`${name}: one campaign has a link of its own, with every message; a missing one says so`, async () => {
    const be = backend(name);
    const s = await site(be);
    await s.open('campaigns', 6);
    assert.deepEqual(be.asked(), ['GET /outreach/summary', 'GET /outreach/campaigns/6']);
    assert.equal(text(byTag(s.panel(), 'h2')[0]), 'Wave 2: press');
    assert.equal(links(s.panel(), '← All campaigns')[0].attrs.href, '#/outreach/campaigns');
    const [row, messages] = byClass(s.panel(), 'outreach-table');
    assert.deepEqual(rowsOf(row).map((r) => r[10]), ['PauseCancel campaign']);
    assert.deepEqual(rowsOf(messages).map((r) => [r[0], r[3], r[6]]), [['ana@devnotes.example', 'sent', ''], ['old@gone.example', 'bouncedcontact: bounced', ''],
      ['jo@radiowave.example', 'queued', ''], ['kim@late.example', 'failed', 'May have gone out: the server restarted while sending.']]);

    await s.open('campaigns', 999);
    assert.match(text(s.panel()), /There is no such campaign \(any more\)\./, 'a 404 with a body or without one');
  });

  test(`${name}: Templates previews an email, sends a test, and remembers the address`, async () => {
    const be = backend(name);
    const s = await site(be, { testPlaceholder: 'me@site.example' });
    const key = name === 'tuneping' ? 'radio-stations' : 'club';
    await s.open('templates', key, 'de', 42);
    assert.deepEqual(be.asked(), ['GET /outreach/summary', 'GET /outreach/templates', ['POST /outreach/preview', { template: key, language: 'de', contactId: 42 }]], 'the deep link from a contact previews at once; a numeric id is sent as a number');
    const frame = byTag(s.panel(), 'iframe')[0];
    assert.deepEqual([frame.attrs.sandbox, frame.srcdoc], ['', be.data.preview.html], 'the email’s HTML only ever enters a sandboxed frame');
    assert.match(text(s.panel()), /To: alex@example\.comSubject: /);
    assert.deepEqual(rowsOf(byClass(s.panel(), 'outreach-table')[0]).map((r) => [r[0], r[3]]), name === 'tuneping' ? [['press-tech', 'de es'], ['radio-stations', 'de'], ['follow-up', '—']] : [['press', 'de ja'], ['club', 'fr']]);

    const to = control(s.panel(), 'Send a test to');
    assert.equal(to.attrs.placeholder, 'me@site.example');
    control(s.panel(), 'Contact number').value = '';
    to.value = 'owner@site.example';
    await click(buttons(s.panel(), 'Send test')[0]);
    assert.deepEqual(be.asked(), [['POST /outreach/test', { to: 'owner@site.example', template: key, language: 'de', contactId: null }]]);
    assert.equal(s.toasts.pop(), 'success: Sent to owner@site.example (subject marked [Test]).');
    assert.equal(store['www.example.test.outreach.testTo'], 'owner@site.example');

    be.on('POST', /^\/outreach\/test$/, () => be.json({ ok: false, messageId: null, error: 'MessageRejected: Email address is not verified.' }));
    await click(buttons(s.panel(), 'Send test')[0]);
    assert.equal(s.toasts.pop(), 'error: Not sent: MessageRejected: Email address is not verified.');

    // Both backends type the contact id as a number: text in the box is refused here, in words about the box, and nothing is sent.
    be.asked();
    control(s.panel(), 'Contact number').value = '12a';
    for (const label of ['Preview', 'Send test']) {
      await click(buttons(s.panel(), label)[0]);
      assert.equal(s.toasts.pop(), 'error: “12a” is not a contact number. Use the number in a contact’s Preview link, or leave the box empty for a sample contact.');
    }
    assert.deepEqual(be.asked(), []);
    assert.equal(page.activeElement, control(s.panel(), 'Contact number'));
    assert.match(text(s.panel()), /If it looks unstyled, your site’s security policy is removing the email’s styles here, not from the email\./, 'said on the screen: a strict policy strips the styling of the preview');
  });

  test(`${name}: Do not contact lists, searches, adds and removes`, async () => {
    const be = backend(name);
    const s = await site(be);
    await s.open('do-not-contact');
    assert.deepEqual(be.asked(), ['GET /outreach/summary', 'GET /outreach/suppressions?limit=1000']);
    assert.match(text(s.panel()), /31 entries\. A bare domain stops everyone there\. Showing the newest 3: search to find an older one\./);
    const [table] = byClass(s.panel(), 'outreach-table');
    assert.deepEqual(rowsOf(table).map((r) => [r[0], r[1], r[4]]), [['old@gone.example', 'bounce', ''], ['pr-agency.example', 'manual', 'Remove'], ['sam@left.example', 'unsubscribe', '']], 'only what a person added can be removed');

    control(s.panel(), 'Search the list').value = 'gone.example';
    await submit(byTag(s.panel(), 'form')[0]);
    assert.deepEqual(be.asked(), ['GET /outreach/suppressions?limit=1000&q=gone.example']);
    assert.match(text(s.panel()), /3 of 31 entries have “gone\.example” in the address\./);

    control(s.panel(), 'Addresses or whole domains').value = 'a@x.example\nspam.example, b@x.example';
    await click(buttons(s.panel(), 'Add to the list')[0]);
    assert.deepEqual(be.asked(), [['POST /outreach/suppressions', { emails: ['a@x.example', 'spam.example', 'b@x.example'], reason: 'manual', detail: 'Added by you' }], 'GET /outreach/suppressions?limit=1000&q=gone.example']);
    assert.equal(s.toasts.pop(), 'success: 3 added to the list.');

    await click(buttons(s.panel(), 'Remove')[0]);
    assert.deepEqual(s.confirms.pop(), ['Allow emails to pr-agency.example again?', { label: 'Remove', detail: 'It comes off the do-not-contact list.' }]);
    assert.deepEqual(be.asked()[0], ['POST /outreach/suppressions/delete', { emails: ['pr-agency.example'] }]);
  });

  test(`${name}: every control has a label, every table cell its column’s name, and nothing is styled inline`, async () => {
    const be = backend(name);
    const s = await site(be);
    for (const tab of [['overview'], ['contacts'], ['campaigns'], ['campaigns', 6], ['templates'], ['do-not-contact']]) {
      const root = await s.open(...tab);
      if (tab[0] === 'contacts') await click(buttons(root, 'Edit')[0]);
      for (const el of all(root)) {
        assert.ok(!('style' in el.attrs) && el.tag !== 'style', `${tab.join('/')}: no style attribute, no <style>`);
        assert.ok(!('title' in el.attrs) || el.tag === 'iframe', `${tab.join('/')}: no explanation is left to a hover (title on <${el.tag}>)`);
        if (['input', 'select', 'textarea'].includes(el.tag)) {
          const labelled = el.attrs['aria-label'] || (() => { for (let x = el.parent; x; x = x.parent) if (x.tag === 'label') return text(x); return ''; })();
          assert.ok(labelled, `${tab.join('/')}: a <${el.tag}> without a label`);
        }
        if (el.tag === 'button') assert.ok(el.attrs.type, `${tab.join('/')}: “${text(el)}” says whether it submits`);
      }
      for (const table of byClass(root, 'outreach-table')) {
        const heads = byTag(table, 'th').map((th) => ({ name: text(th), quiet: th.children.some((c) => typeof c === 'object' && hasClass(c, 'outreach-sr')) }));
        assert.ok(heads.every((x) => x.name), 'every column has a name, shown or read out');
        for (const tr of byTag(table, 'tr').filter((r) => !hasClass(r, 'outreach-detail') && r.children.length === heads.length && r.children[0].tag === 'td')) {
          tr.children.forEach((td, i) => assert.equal(td.attrs['data-label'], heads[i].quiet ? undefined : heads[i].name, 'a stacked row on a phone still says what each value is'));
        }
      }
    }
  });
}

// --- Next step ---------------------------------------------------------------------

test('Next step: blockers, then paused, drafts, sending, new contacts; else nothing waiting', () => {
  const campaign = (id, status, o = {}) => ({ id, name: `C${id}`, status, queued: 0, sentToday: 0, dailyLimit: 40, pausedReason: null, ...o });
  const kinds = (summary) => nextSteps(summary).map((x) => x.kind);
  assert.deepEqual(nextSteps({ contacts: { total: 0, byStatus: {} }, campaigns: [] }), [{ kind: 'import', text: 'No contacts yet. Import a list to begin.' }], 'an empty backend: the next step is known');
  assert.deepEqual(kinds({}), ['import']);
  assert.deepEqual(nextSteps({ contacts: { total: 9, byStatus: { contacted: 9 } }, campaigns: [campaign(1, 'done'), campaign(2, 'cancelled')] }), [], 'nothing waiting');
  assert.deepEqual(nextSteps({ contacts: { byStatus: { contacted: 9 } } }), [], 'a summary without `total`: the statuses are added up');

  const all5 = { settings: { blockers: ['No postal address is set.', 'No reply address is set.'] }, contacts: { byStatus: { new: 500 } },
    campaigns: [campaign(1, 'sending', { queued: 61, sentToday: 12 }), campaign(2, 'draft', { queued: 120 }), campaign(3, 'paused', { queued: 22, pausedReason: '1 complaint (the limit is 1).' }), campaign(4, 'done')] };
  assert.deepEqual(kinds(all5), ['blocked', 'paused', 'draft', 'sending', 'contacts'], 'in that order, whatever order the campaigns come in');
  const [blocked, paused, draft, sending, fresh] = nextSteps(all5);
  assert.deepEqual(blocked.items, ['No postal address is set.', 'No reply address is set.']);
  assert.equal(paused.text, '“C3” is paused: 1 complaint (the limit is 1).');
  assert.equal(draft.text, '“C2” is a draft. 120 emails queued: send yourself a test, then Start.');
  assert.equal(sending.text, '“C1” is sending: 12 of 40 today, 61 still queued.');
  assert.deepEqual([fresh.count, fresh.approximate, fresh.text], [297, true, 'About 297 new contacts are not in any campaign yet.'], '500 new less the 203 queued in open campaigns');

  assert.deepEqual(nextSteps({ contacts: { byStatus: { new: 1 } } }).map((x) => x.text), ['1 new contact is not in any campaign yet.'], 'exact when no campaign is open');
  // The summary cannot tell whose emails are queued. When the queue is as long as the list of new contacts, the step says only what is known.
  const full = nextSteps({ contacts: { byStatus: { new: 100 } }, campaigns: [campaign(1, 'draft', { queued: 100 })] });
  assert.deepEqual(full.map((x) => x.kind), ['draft', 'contacts']);
  assert.deepEqual([full[1].count, full[1].approximate, full[1].text], [100, true, '100 contacts are new; some or all of them may already be queued in an open campaign.']);
  assert.equal(nextSteps({ contacts: { byStatus: { new: 50 } }, campaigns: [campaign(1, 'sending', { name: 'Follow-up', queued: 200 })] })[1].text,
    '50 contacts are new; some or all of them may already be queued in an open campaign.', 'a follow-up queues people who are not new: the 50 new contacts are still said');
  assert.equal(nextSteps({ contacts: { byStatus: { new: 1 } }, campaigns: [campaign(1, 'draft', { queued: 3 })] })[1].text, '1 contact is new; it may already be queued in an open campaign.');
  assert.equal(nextSteps({ campaigns: [campaign(1, 'draft', { queued: 1 })] })[0].text, '“C1” is a draft. 1 email queued: send yourself a test, then Start.');
  assert.equal(nextSteps({ campaigns: [campaign(1, 'paused')] })[0].text, '“C1” is paused: no reason was recorded.');
});

test('Next step sits at the top of the Overview, with Resume and Start where they can work', async () => {
  const be = backend('tuneping');
  const s = await site(be);
  await s.open('overview');
  const block = () => byClass(s.panel(), 'outreach-next')[0];
  assert.equal(s.panel().children[0].children[0], block(), 'the very first thing on the tab');
  assert.deepEqual(byTag(block(), 'li').map((li) => text(li)), [
    '“Follow-up: developers” is paused: 1 complaint (the limit is 1).ResumeOpen it',
    '“Wave 3: stations” is a draft. 120 emails queued: send yourself a test, then Start.Send a testStartOpen it',
    '“Wave 2: press” is sending: 12 of 40 today, 61 still queued.See progress',
    'About 98 new contacts are not in any campaign yet.Build a campaign']);
  assert.deepEqual(byTag(block(), 'a').map((a) => a.attrs.href), ['#/outreach/campaigns/5', '#/outreach/templates', '#/outreach/campaigns/7', '#/outreach/campaigns/6', '#/outreach/campaigns/new']);
  be.asked();

  // Resume from here: the same route as Start, then the figures are read again and the focus lands on what took the button's place.
  be.on('GET', /^\/outreach\/summary$/, () => be.json({ ...be.data.summary, campaigns: be.data.summary.campaigns.map((c) => (c.id === 5 ? { ...c, status: 'sending', pausedReason: null } : c)) }));
  await click(buttons(block(), 'Resume')[0]);
  assert.match(s.confirms.pop()[0], /^Resume “Follow-up: developers”\?$/);
  assert.deepEqual(be.asked(), [['POST /outreach/campaigns/5/start', {}], 'GET /outreach/summary', 'GET /outreach/events?limit=30']);
  assert.deepEqual(byTag(block(), 'li').map((li) => text(li).split('”')[0]), ['“Wave 3: stations', '“Wave 2: press', '“Follow-up: developers', 'About 98 new contacts are not in any campaign yet.Build a campaign']);
  assert.equal(text(byTag(block(), 'li')[2]), '“Follow-up: developers” is sending: 0 of 40 today, 22 still queued.See progress');
  assert.equal(page.activeElement, links(block(), 'See progress').find((a) => a.attrs.href === '#/outreach/campaigns/5'), 'the focus stays in this block, on that campaign’s link');

  // A refusal is said under the step that was pressed, and is still there when the block is drawn again.
  be.on('POST', /^\/outreach\/campaigns\/7\/start$/, () => be.json({ error: 'The sender’s postal address is not set.' }, 409));
  page.activeElement = null; // as the browser leaves it: the button was disabled while the dialog was open
  await click(buttons(block(), 'Start')[0]);
  const refused = () => byClass(block(), 'outreach-refused').map((el) => [text(el), el.attrs.role]).filter(([said]) => said);
  assert.deepEqual(refused(), [['The sender’s postal address is not set.', 'alert']]);
  assert.equal(s.problem(), '', 'not in the line above the tabs, a screen away');
  assert.deepEqual([page.activeElement, page.activeElement.focused], [buttons(block(), 'Start')[0], { preventScroll: true }], 'and the keyboard is back on the button, not on <body>');
  await running().at(-1).fn();
  assert.deepEqual(refused(), [['The sender’s postal address is not set.', 'alert']], 'after a refresh too');

  // With a blocker nothing can start, so the block offers no Start or Resume: it says what is missing.
  be.on('GET', /^\/outreach\/summary$/, () => be.json({ ...be.data.summary, settings: { ...be.data.summary.settings, blockers: ['TUNEPING_OUTREACH_POSTAL_ADDRESS is not set (every e-mail carries the sender\'s postal address).'] } }));
  await s.open('overview');
  assert.equal(block().children[1].children[0].attrs.role, 'alert');
  assert.match(text(block()), /^Next stepNothing can be sent yet\.TUNEPING_OUTREACH_POSTAL_ADDRESS is not set/);
  assert.deepEqual(byTag(block(), 'button').map((b) => text(b)), []);

  be.on('GET', /^\/outreach\/summary$/, () => be.json({ ...be.data.summary, campaigns: [], contacts: { ...be.data.summary.contacts, byStatus: { contacted: 5 } } }));
  await s.open('overview');
  assert.equal(text(block()), 'Next stepNothing waiting.');

  // A backend with nothing in it yet: the next step is to import, and the link opens the import form.
  be.on('GET', /^\/outreach\/summary$/, () => be.json({ ...be.data.summary, campaigns: [], contacts: { total: 0, byStatus: {}, bySegment: [], byTemplate: [] } }));
  await s.open('overview');
  assert.equal(text(block()), 'Next stepNo contacts yet. Import a list to begin.Import contacts');
  await click(links(block(), 'Import contacts')[0]);
  assert.equal(location.hash, '#/outreach/contacts/import');
  assert.equal(byClass(s.panel(), 'outreach-import')[0].attrs.open, '', 'the import form is open');
  await s.open('contacts');
  assert.equal(byClass(s.panel(), 'outreach-import')[0].attrs.open, undefined, 'closed on the plain Contacts tab');
});

// --- campaign actions -----------------------------------------------------------------

test('start, pause, cancel and the daily limit send exactly the contract’s method, path and body', async () => {
  const be = backend('tapelark');
  const s = await site(be);
  await s.open('campaigns');
  be.asked();
  const press = (label, name) => click(buttons(s.panel(), label).find((b) => b.attrs['aria-label'] === `${label} ${name}`));

  await press('Start', 'Wave 3: stations');
  assert.deepEqual(s.confirms.pop(), ['Start “Wave 3: stations”?', { label: 'Start', detail: "120 emails will go out, at most 40 a day (9:00–17:00, Monday to Friday, the contact's time)." }]);
  assert.deepEqual(be.asked(), [['POST /outreach/campaigns/7/start', {}], 'GET /outreach/campaigns']);
  assert.equal(s.toasts.pop(), 'success: Started “Wave 3: stations”.');

  await press('Pause', 'Wave 2: press');
  assert.deepEqual(s.confirms, [], 'a pause asks nothing');
  assert.deepEqual(be.asked(), [['POST /outreach/campaigns/6/pause', {}], 'GET /outreach/campaigns']);

  await press('Resume', 'Follow-up: developers');
  s.confirms.pop();
  assert.deepEqual(be.asked(), [['POST /outreach/campaigns/5/start', {}], 'GET /outreach/campaigns'], 'resume is the start route');

  // "Cancel campaign", and a question that does not use the word: the dialog's own way out is a button named Cancel.
  s.answers.push(false);
  page.activeElement = null; // as the browser leaves it: a disabled button loses the focus, and the dialog cannot give it back
  await press('Cancel campaign', 'Wave 2: press');
  assert.deepEqual(s.confirms.pop(), ['Drop the rest of “Wave 2: press”?', { danger: true, label: 'Drop 61 emails', detail: 'Its 61 queued emails will never be sent, and the campaign is closed as cancelled. This cannot be undone.' }]);
  assert.deepEqual(be.asked(), [], 'Cancel in the dialog sends nothing');
  const pressed = buttons(s.panel(), 'Cancel campaign').find((b) => b.attrs['aria-label'] === 'Cancel campaign Wave 2: press');
  assert.deepEqual([page.activeElement, pressed.focused, pressed.disabled], [pressed, { preventScroll: true }, false], 'the focus is back on the button that was pressed, not on <body>');
  await press('Cancel campaign', 'Wave 2: press');
  assert.deepEqual(be.asked(), [['POST /outreach/campaigns/6/cancel', {}], 'GET /outreach/campaigns']);
  assert.equal(buttons(s.panel(), 'Cancel').length, 0, 'no button on the tab is called just “Cancel”');

  // The daily limit: a small form under the row, not a prompt().
  const change = byTag(s.panel(), 'button').find((b) => b.attrs['aria-label'] === 'Change the daily limit of Wave 3: stations');
  await click(change);
  const form = byClass(s.panel(), 'outreach-small-form')[0];
  const input = control(form, 'Emails a day');
  assert.equal(page.activeElement, input);
  assert.equal(input.value, '40');
  input.value = '9000';
  await submit(form);
  assert.equal(text(byClass(form, 'outreach-error')[0]), 'A daily limit is a whole number from 1 to 5,000.');
  assert.deepEqual(be.asked(), []);
  input.value = '100';
  await submit(form);
  assert.deepEqual(be.asked(), [['POST /outreach/campaigns/7/limit', { dailyLimit: 100 }], 'GET /outreach/campaigns']);
  assert.equal(s.toasts.pop(), 'success: “Wave 3: stations” now sends at most 100 a day.');

  // Close (or Escape) closes the form and gives the focus back to "Change".
  const reopened = byTag(s.panel(), 'button').find((b) => b.attrs['aria-label'] === 'Change the daily limit of Wave 3: stations');
  await click(reopened);
  assert.deepEqual(byTag(byClass(s.panel(), 'outreach-small-form')[0], 'button').map((b) => text(b)), ['Save', 'Close']);
  await fire(byClass(s.panel(), 'outreach-small-form')[0], 'keydown', { key: 'Escape' });
  assert.equal(byClass(s.panel(), 'outreach-small-form').length, 0);
  assert.equal(page.activeElement, reopened);
});

test('a 409 on Start shows the backend’s own reason under that campaign’s row, and it stays there', async () => {
  /** What is said in the fold-out lines under the rows of a table: [text, role] of each that is shown. */
  const said = (table) => byClass(table, 'outreach-detail').filter((tr) => !tr.hidden).map((tr) => { const p = byClass(tr, 'outreach-error')[0]; return [text(p), p.attrs.role]; });
  for (const [name, body, reason] of [
    ['tapelark', { error: 'Outreach:PostalAddress is not set (every email carries the sender\'s postal address).' }, 'Outreach:PostalAddress is not set (every email carries the sender\'s postal address).'],
    ['tuneping', { type: 'about:blank', title: 'Conflict', detail: 'Only a draft or a paused campaign can start.', status: 409 }, 'Only a draft or a paused campaign can start.'],
    ['tuneping', { title: 'Conflict' }, 'Conflict'],
    ['tapelark', null, 'The backend answered 409 without saying why.'],
  ]) {
    const be = backend(name);
    const s = await site(be);
    await s.open('overview');
    be.asked();
    const table = () => byClass(s.panel(), 'outreach-table')[2];
    assert.deepEqual(said(table()), []);
    be.on('POST', /^\/outreach\/campaigns\/7\/start$/, () => be.json(body, 409));
    page.activeElement = null; // as the browser leaves it after the dialog: the pressed button was disabled
    await click(buttons(table(), 'Start')[0]);
    assert.deepEqual(be.asked(), [['POST /outreach/campaigns/7/start', {}]], 'nothing is re-read after a refusal');
    assert.deepEqual(said(table()), [[reason, 'alert']], 'under the row of the campaign that was refused');
    assert.equal(s.problem(), '', 'not in the line above the tabs, which may be thousands of pixels away');
    assert.equal(s.toasts.pop(), `error: ${reason}`);
    const start = buttons(table(), 'Start')[0];
    assert.deepEqual([start.disabled, page.activeElement, start.focused], [false, start, { preventScroll: true }], 'the button works again and has the keyboard focus back');

    // It outlives the toast and the next refresh, and goes when the action is tried again.
    await running().at(-1).fn();
    assert.deepEqual(said(table()), [[reason, 'alert']], 'still there after the table was drawn again');
    assert.match(text(byClass(s.panel(), 'outreach-next')[0]), new RegExp(`Open it${reason.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'and beside the same campaign in “Next step”');
    be.on('POST', /^\/outreach\/campaigns\/7\/start$/, () => be.json(null, 204));
    await click(buttons(table(), 'Start')[0]);
    assert.deepEqual(said(table()), []);
  }
  assert.equal(errorMessage({ error: { code: 7 }, detail: '', title: 'Bad Request' }, 400), 'Bad Request', 'error, else detail, else title: the first that is text');

  // A failure with no row of its own (the Templates tab) is kept in the line above the tabs.
  const be = backend('tuneping');
  const s = await site(be);
  await s.open('templates');
  be.on('POST', /^\/outreach\/preview$/, () => be.json({ error: 'No such template.' }, 400));
  await click(buttons(s.panel(), 'Preview')[0]);
  assert.equal(s.problem(), 'No such template.');
  assert.equal(byClass(s.screen, 'outreach-problem')[0].attrs.role, 'alert');
});

test('a credential the backend refuses never reaches the plugin: the admin asks for a token', async () => {
  for (const name of BACKENDS) {
    const be = backend(name);
    const s = await site(be);
    store['plain.backend.token'] = 'wrong';
    await s.open('contacts');
    store['plain.backend.token'] = 'owner-token';
    assert.equal(s.root(), undefined, 'the screen is not drawn');
    assert.ok(byTag(s.screen, 'input').some((el) => el.attrs.type === 'password'), 'dataScreen’s token form, with a body on the 401 or without one');
    assert.match(text(s.screen), /Your backend decides who may see this/);
  }
});

// --- contacts: hold, site link, selection ------------------------------------------------

test('Hold asks for the reason in a small form; Release, Replied and Stop send the status', async () => {
  const be = backend('tuneping');
  const s = await site(be);
  await s.open('contacts');
  be.asked();
  const press = (label, email) => click(buttons(s.panel(), label).find((b) => b.attrs['aria-label'] === `${label} ${email}`));

  await press('Hold', 'jo@radiowave.example');
  const form = byClass(s.panel(), 'outreach-small-form')[0];
  const reason = control(form, 'Why hold jo@radiowave.example?');
  assert.deepEqual([reason.value, page.activeElement === reason], ['held by you', true]);
  reason.value = 'wrong desk';
  await submit(form);
  assert.deepEqual(be.asked()[0], ['POST /outreach/contacts/41', { status: 'hold', holdReason: 'wrong desk' }]);

  await press('Release', 'redaktion@funkhaus.example');
  assert.deepEqual(be.asked()[0], ['POST /outreach/contacts/42', { status: 'new' }]);
  await press('Replied', 'ana@devnotes.example');
  assert.deepEqual(be.asked()[0], ['POST /outreach/contacts/43', { status: 'replied' }]);
  s.answers.push(false, true);
  await press('Stop', 'ana@devnotes.example');
  assert.deepEqual(be.asked(), []);
  await press('Stop', 'ana@devnotes.example');
  assert.deepEqual(s.confirms.pop(), ['Never write to ana@devnotes.example again?', { danger: true, label: 'Stop', detail: 'The address goes on the do-not-contact list and stays there.' }]);
  assert.deepEqual(be.asked()[0], ['POST /outreach/contacts/43', { status: 'unsubscribed' }]);
});

test('ticked contacts become a campaign for exactly those contacts, or are erased', async () => {
  const be = backend('tuneping');
  const s = await site(be);
  await s.open('contacts');
  be.asked();
  await click(buttons(s.panel(), 'New campaign from selected')[0]);
  assert.equal(s.toasts.pop(), 'info: Tick the contacts first.');

  const boxes = byTag(byClass(s.panel(), 'outreach-table')[0], 'input').filter((el) => el.attrs.type === 'checkbox');
  boxes[0].checked = true;
  boxes[2].checked = true;
  await click(buttons(s.panel(), 'New campaign from selected')[0]);
  assert.equal(location.hash, '#/outreach/campaigns/selected');
  await s.open('campaigns', 'selected'); // the admin opens the screen again; the selection is kept in the module
  assert.match(text(s.panel()), /2 selected contacts\./);
  control(s.panel(), 'Name').value = 'Hand-picked';
  be.asked();
  await click(buttons(s.panel(), 'Check who gets it')[0]);
  assert.deepEqual(be.asked(), [['POST /outreach/campaigns', { name: 'Hand-picked', template: null, dailyLimit: 40, onePerOutlet: true, dryRun: true, filter: { contactIds: [41, 43] } }]],
    'the ids as the backend gave them (numbers here), and no other filter field: the filter is a strict object');

  await s.open('contacts');
  be.asked();
  const again = byTag(byClass(s.panel(), 'outreach-table')[0], 'input').filter((el) => el.attrs.type === 'checkbox');
  await fire(tick(s.panel(), 'Select all on this page'), 'change', { target: { checked: true } });
  assert.ok(again.every((box) => box.checked));
  await click(buttons(s.panel(), 'Erase selected')[0]);
  assert.equal(s.confirms.pop()[0], 'Erase 4 contacts?');
  assert.deepEqual(be.asked()[0], ['POST /outreach/contacts/delete', { ids: [41, 42, 43, 44], suppress: true }]);
});

// --- the per-contact site link --------------------------------------------------------

test('the preview site link shows when contacts carry the field, when the option says so, or when the summary does', async () => {
  assert.equal(hasFeature('preview', {}, {}, false), false);
  assert.equal(hasFeature('preview', {}, {}, true), true, 'a contact carried the field');
  assert.equal(hasFeature('preview', {}, { features: ['preview'] }, false), true, 'the backend says so');
  assert.equal(hasFeature('preview', { preview: true }, {}, false), true, 'the site says so');
  assert.equal(hasFeature('preview', { preview: false }, { features: ['preview'] }, true), false, 'the site can switch it off');

  const shows = async (name, options) => {
    const be = backend(name);
    const s = await site(be, options);
    await s.open('contacts');
    return { be, s, labels: byTag(s.panel(), 'button').map((b) => text(b)).filter((t) => /site link/i.test(t)) };
  };
  assert.deepEqual((await shows('tuneping', {})).labels, [], 'Tuneping’s contacts have no such field: nothing about it is drawn');
  assert.deepEqual((await shows('tuneping', { features: { preview: true } })).labels.length, 4);
  assert.deepEqual((await shows('tapelark', { features: { preview: false } })).labels, []);

  const { be, s, labels } = await shows('tapelark', {});
  assert.deepEqual(labels, ['Add site link', 'Site link', 'Add site link', 'Add site link'], 'Tapelark’s contacts carry `preview`, set or null');
  assert.deepEqual(links(s.panel(), 'preview site').map((a) => [a.attrs.href, a.attrs.rel]), [['https://tapelark.test/preview/funkhaus/', 'noopener noreferrer']]);
  be.asked();
  await click(buttons(s.panel(), 'Site link')[0]);
  const form = byClass(s.panel(), 'outreach-small-form')[0];
  const input = control(form, 'Preview website for redaktion@funkhaus.example');
  assert.equal(input.value, 'https://tapelark.test/preview/funkhaus/');
  input.value = ' ';
  await submit(form);
  assert.deepEqual(be.asked()[0], ['POST /outreach/contacts/42', { preview: '' }], 'empty removes it');

  // The CSV column is read only where the link exists.
  const csvText = 'Email,Preview URL\na@x.example,https://x.example/p/';
  assert.deepEqual(parseImport(csvText, { preview: true }).contacts, [{ email: 'a@x.example', preview: 'https://x.example/p/' }]);
  assert.deepEqual(parseImport(csvText), { contacts: [{ email: 'a@x.example' }], ignored: ['preview url'] });
});

// --- import -------------------------------------------------------------------------

test('a CSV is read by its headers: aliases, the site’s own column names, quotes, tabs and semicolons', () => {
  const { contacts, ignored } = parseImport([
    'E-mail,Name,First Name,Company,Segment,Priority,Lang,Country,Website,Notes,Tags,Status,Hold reason,Last episode,Shoe size',
    'Jo@Radiowave.example,"Marsh, Jo",Jo,"Radiowave ""Weekly""",press,A,en,GB,https://radiowave.example,"line one\nline two",wave-1; uk|vip,hold,asked to wait,2026-10-01,44',
    ',,,,,,,,,,,,,,',
    'second@x.example,,,,,,,,,,,,,next week,',
  ].join('\r\n'));
  assert.deepEqual(contacts, [
    { email: 'Jo@Radiowave.example', name: 'Marsh, Jo', firstName: 'Jo', outlet: 'Radiowave "Weekly"', segment: 'press', priority: 'A', language: 'en', country: 'GB', website: 'https://radiowave.example',
      note: 'line one\nline two', tags: ['wave-1', 'uk', 'vip'], status: 'hold', holdReason: 'asked to wait', lastEpisode: '2026-10-01' },
    { email: 'second@x.example' }], 'an empty line is skipped; a date that is not one is left out');
  assert.deepEqual(ignored, ['shoe size'], 'a column nothing reads is named, not silently dropped');

  // The site's word for the outlet, and its csvColumns, are headers too (here: a site whose outlets are schools).
  const school = parseImport('School,Head teacher,Email,County\nHillside Primary,Ms Okoro,office@hillside.example,Kent', { outlet: 'school', columns: { name: ['head teacher'], segment: 'county' } });
  assert.deepEqual(school, { contacts: [{ outlet: 'Hillside Primary', name: 'Ms Okoro', email: 'office@hillside.example', segment: 'Kent' }], ignored: [] });
  assert.deepEqual(parseImport('Show,Email\nMorning Mix,a@x.example').ignored, ['show'], 'a press site adds its words through csvColumns; without them the column is reported');
  assert.deepEqual(parseImport('Show,Email\nMorning Mix,a@x.example', { columns: { outlet: ['show', 'publication'] } }).contacts, [{ outlet: 'Morning Mix', email: 'a@x.example' }]);

  assert.deepEqual(parseImport('Email\tOutlet\na@x.example\tTab, Inc.').contacts, [{ email: 'a@x.example', outlet: 'Tab, Inc.' }], 'cells copied out of a spreadsheet');
  assert.deepEqual(parseImport('Email;Outlet\na@x.example;"Semi; Colon"').contacts, [{ email: 'a@x.example', outlet: 'Semi; Colon' }]);
  assert.throws(() => parseImport('Name,Outlet\nJo,Radiowave'), /needs an “Email” column/);

  const json = [{ email: 'a@x.example', tags: ['x'], anything: 1 }];
  assert.deepEqual(parseImport(JSON.stringify({ contacts: json })).contacts, json, 'JSON goes through as it is');
  assert.deepEqual(parseImport(JSON.stringify(json)).contacts, json);
  assert.throws(() => parseImport('{"contacts": [}'), /looks like JSON but does not parse/);
  assert.throws(() => parseImport('{"people": []}'), /needs a list of contacts/);
  assert.deepEqual(parseImport('  '), { contacts: [], ignored: [] });
});

test('an import goes up in batches the backend accepts, and the answers are added up', async () => {
  const be = backend('tuneping');
  const s = await site(be);
  await s.open('contacts');
  be.asked();
  be.on('POST', /^\/outreach\/contacts$/, (m, body) => be.json({ created: body.contacts.length - 1, updated: 1,
    held: [{ email: body.contacts[0].email, reason: 'no mail server for x.example' }], skipped: [] }));
  const lines = ['Email,Outlet,Twitter', ...Array.from({ length: 2300 }, (_, i) => `p${i}@x.example,Outlet ${i},@p${i}`)];
  control(s.panel(), '…or paste it here').value = lines.join('\n');
  // A column nothing reads is asked about before the first request, not reported after the contacts are written.
  s.answers.push(false);
  await click(buttons(s.panel(), 'Import')[0]);
  assert.deepEqual(s.confirms.pop(), ['Import without the column “twitter”?', { label: 'Import anyway',
    detail: 'Nothing here reads that header, so 2,300 contacts would be written without it. Rename the header to one this screen knows, or have the site add it to the plugin’s csvColumns option.' }]);
  assert.deepEqual(be.asked(), [], 'answered Cancel: nothing was sent');
  assert.match(text(byTag(s.panel(), 'details')[0]), /Nothing was imported\. Not read: twitter\./);
  await click(buttons(s.panel(), 'Import')[0]);
  assert.equal(s.confirms.length, 1, 'asked again, and this time the answer is yes');
  s.confirms.length = 0;
  const posts = be.asked().filter((r) => Array.isArray(r));
  assert.deepEqual(posts.map(([route, body]) => [route, body.mode, body.contacts.length]), [['POST /outreach/contacts', 'fill', 1000], ['POST /outreach/contacts', 'fill', 1000], ['POST /outreach/contacts', 'fill', 300]]);
  assert.deepEqual(posts[2][1].contacts[299], { email: 'p2299@x.example', outlet: 'Outlet 2299' });
  const said = text(byTag(s.panel(), 'details')[0]);
  assert.match(said, /2,297 added, 3 updated, 3 put on hold, 0 skipped\./);
  assert.match(said, /Columns left out because nothing here reads them: twitter\./);
  assert.match(said, /p1000@x\.example: no mail server for x\.example/);

  // A backend that takes fewer per request says so through the importBatch option.
  const small = await site(be, { importBatch: 200 });
  await small.open('contacts');
  be.asked();
  control(small.panel(), '…or paste it here').value = lines.slice(0, 451).join('\n');
  control(small.panel(), 'Contacts already known').value = 'replace';
  await click(buttons(small.panel(), 'Import')[0]);
  assert.deepEqual(be.asked().filter((r) => Array.isArray(r)).map(([, body]) => [body.mode, body.contacts.length]), [['replace', 200], ['replace', 200], ['replace', 50]]);

  assert.deepEqual(small.confirms.splice(0).map(([title]) => title), ['Import without the column “twitter”?']);

  control(small.panel(), '…or paste it here').value = 'Name\nJo';
  await click(buttons(small.panel(), 'Import')[0]);
  assert.equal(small.toasts.pop(), 'error: The CSV needs an “Email” column in its first row.');
  assert.match(text(byTag(small.panel(), 'details')[0]), /The CSV needs an “Email” column in its first row\.$/, 'said under the Import button too, where the result would be');

  // A site whose lists use other headers: without csvColumns the outlet column would be lost, so the owner is asked; with it nothing is asked.
  const press = 'Email,Name,Outlet / show,Segment\ned@mag.example,Ed,The Mag,press';
  control(small.panel(), '…or paste it here').value = press;
  small.answers.push(false);
  be.asked();
  await click(buttons(small.panel(), 'Import')[0]);
  assert.deepEqual([small.confirms.pop()[0], be.asked()], ['Import without the column “outlet / show”?', []]);
  const told = await site(be, { csvColumns: { outlet: ['show', 'publication', 'outlet / show'] } });
  await told.open('contacts');
  be.asked();
  control(told.panel(), '…or paste it here').value = press;
  await click(buttons(told.panel(), 'Import')[0]);
  assert.deepEqual([told.confirms, be.asked()[0]], [[], ['POST /outreach/contacts', { mode: 'fill', contacts: [{ email: 'ed@mag.example', name: 'Ed', outlet: 'The Mag', segment: 'press' }] }]]);
});

// --- languages ----------------------------------------------------------------------

test('languages come from the backend: the summary, else the templates’ list, else the templates themselves', () => {
  const items = [{ key: 'a', language: 'fr' }, { key: 'a', language: 'en' }, { key: 'b', language: 'de' }, { key: 'b', language: 'fr' }];
  assert.deepEqual(languagesOf({ languages: ['en', 'ro', 'hi'] }, { languages: ['en', 'de'], items }), ['en', 'ro', 'hi'], 'summary.languages wins');
  assert.deepEqual(languagesOf({ languages: [] }, { languages: ['en', 'de', 'sv'], items }), ['en', 'de', 'sv'], 'Tuneping: `languages` beside the templates');
  assert.deepEqual(languagesOf({}, { items }), ['en', 'de', 'fr'], 'Tapelark: the distinct languages of the templates, English first');
  assert.deepEqual(languagesOf({}, { items: [] }), ['en']);
  assert.deepEqual(languagesOf(undefined, null), ['en'], 'before the templates have answered');
  assert.deepEqual(templateKeys({ contacts: { byTemplate: [{ key: 'old' }, { key: '—' }, { key: 'a' }] } }, { items }), ['a', 'b', 'old'], 'every template of the backend, then what contacts still use');
});

test('a backend that puts `languages` and `features` in its summary needs nothing else', async () => {
  const be = backend('tapelark');
  be.data.summary.languages = ['en', 'ro', 'hi'];
  const s = await site(be);
  await s.open('campaigns');
  assert.deepEqual(byClass(s.panel(), 'outreach-checks').find((el) => text(el.children[0]) === 'Language').children.filter((c) => c.tag === 'label').map((l) => text(l)), ['en', 'ro', 'hi']);
});

// --- a backend without Amazon SES -------------------------------------------------------

test('the SES blocks are drawn only when the summary has them', async () => {
  const be = backend('tuneping');
  Object.assign(be.data.summary, { ses: null, deliverability: { outreach: be.data.summary.deliverability.outreach, account: null, accountError: null } });
  be.data.summary.settings.transport = 'log';
  const s = await site(be);
  await s.open('overview');
  const shown = text(s.panel());
  assert.match(shown, /Sends to the log only \(nothing leaves the backend\) as/);
  assert.doesNotMatch(shown, /Amazon|Whole mail account|SES/);
  assert.equal(byTag(s.panel(), 'details').length, 0);
  assert.equal(byClass(s.panel(), 'badge').length, 0);
  assert.equal(byClass(s.panel(), 'outreach-table').length, 3, 'own days, campaigns, events');
});

// --- auto-refresh ----------------------------------------------------------------------

test('auto-refresh: runs only while a campaign is sending, the tab is visible and the screen is shown; never two requests at once', async () => {
  const calls = [];
  let sending = true, alive = true, visible = true, release = null;
  const timers = { set: [], setInterval(fn, ms) { const t = { fn, ms, cleared: false }; timers.set.push(t); return t; }, clearInterval(t) { t.cleared = true; } };
  const loop = autoRefresh({ timers, sending: () => sending, alive: () => alive, visible: () => visible, tick: () => { calls.push('tick'); return new Promise((resolve) => { release = resolve; }); } });
  assert.deepEqual([loop.active, timers.set.length, timers.set[0].ms], [true, 1, 30000], 'about every 30 seconds');
  loop.start();
  assert.equal(timers.set.length, 1, 'starting twice keeps one timer');

  const first = loop.beat();
  await loop.beat();
  assert.deepEqual(calls, ['tick'], 'a beat while the last request is still out does nothing');
  release(); await first;
  assert.equal(loop.active, true);

  visible = false;
  await loop.beat();
  assert.deepEqual(calls, ['tick'], 'a hidden browser tab asks nothing');
  visible = true;
  const second = loop.beat(); release(); await second;
  assert.equal(calls.length, 2);

  sending = false;
  const third = loop.beat(); release(); await third;
  assert.deepEqual([loop.active, timers.set[0].cleared], [false, true], 'the campaign finished: the timer is cleared');
  loop.start();
  assert.equal(timers.set.length, 1, 'and does not start while nothing is sending');
  sending = true;
  loop.start();
  assert.deepEqual([loop.active, timers.set.length], [true, 2], 'started again once something sends');
  alive = false;
  await loop.beat();
  assert.deepEqual([loop.active, calls.length], [false, 3], 'the screen is gone: stopped, and nothing asked');

  const refused = autoRefresh({ timers, sending: () => true, alive: () => true, visible: () => true, tick: async () => { throw Object.assign(new Error('expired'), { status: 401 }); } });
  await refused.beat();
  assert.equal(refused.active, false, 'a refused request ends it: the admin is on its way back to sign-in');
  const flaky = autoRefresh({ timers, sending: () => true, alive: () => true, visible: () => true, tick: async () => { throw new Error('network'); } });
  await flaky.beat();
  assert.equal(flaky.active, true, 'a failed one is tried again at the next beat');
  assert.equal(autoRefresh({ timers, sending: () => false, alive: () => true, tick: async () => {} }).active, false);
});

test('auto-refresh in the screen: the figures update in place, and it stops when nothing sends or the screen is left', async () => {
  intervals.length = 0;
  const be = backend('tuneping');
  const s = await site(be);
  await s.open('overview');
  assert.deepEqual(running().map((t) => t.ms), [30000], 'a campaign is sending: one timer');
  assert.match(text(s.panel()), /A campaign is sending: these figures refresh by themselves about every 30 seconds/);
  be.asked();

  const row = () => rowsOf(byClass(s.panel(), 'outreach-table')[2])[1];
  be.data.summary.campaigns[1] = { ...be.data.summary.campaigns[1], sent: 118, queued: 60, sentToday: 13 };
  const focused = buttons(s.panel(), 'Pause')[0];
  focused.focus();
  await running()[0].fn();
  assert.deepEqual(be.asked(), ['GET /outreach/summary', 'GET /outreach/events?limit=30'], 'the summary, then what bounced: one after the other');
  assert.deepEqual([row()[2], row()[3], row()[9]], ['60', '118', '13/40 Change']);
  assert.match(text(byClass(s.panel(), 'outreach-next')[0]), /“Wave 2: press” is sending: 13 of 40 today, 60 still queued\./);
  assert.notEqual(buttons(s.panel(), 'Pause')[0], focused, 'the table was drawn again');
  assert.equal(page.activeElement, buttons(s.panel(), 'Pause')[0], '…and the keyboard focus was put back on the same button');
  assert.deepEqual(page.activeElement.focused, { preventScroll: true }, '…without scrolling to it: the reader may be looking at another part of the page');
  assert.deepEqual(s.toasts, [], 'nothing changed by itself: nothing is said');

  // An open small form is not redrawn from under the owner.
  await click(byTag(s.panel(), 'button').find((b) => b.attrs['aria-label'] === 'Change the daily limit of Wave 2: press'));
  await running()[0].fn();
  assert.deepEqual(be.asked(), [], 'no refresh while the limit form is open');
  await click(buttons(byClass(s.panel(), 'outreach-small-form')[0], 'Close')[0]);

  page.visibilityState = 'hidden';
  await running()[0].fn();
  assert.deepEqual(be.asked(), [], 'nothing is asked while the browser tab is hidden');
  page.visibilityState = 'visible';

  be.data.summary.campaigns[1] = { ...be.data.summary.campaigns[1], status: 'done', queued: 0 };
  await running()[0].fn();
  assert.deepEqual(be.asked(), ['GET /outreach/summary', 'GET /outreach/events?limit=30']);
  assert.deepEqual(running(), [], 'nothing is sending any more: the timer is cleared');
  assert.deepEqual(s.toasts.splice(0), ['success: “Wave 2: press” has sent everything.'], 'what a campaign did by itself is said once, in a toast');
  assert.doesNotMatch(text(s.panel()), /refresh by themselves/);

  // Starting a campaign starts it again; leaving the screen ends it without another request.
  be.data.summary.campaigns[0] = { ...be.data.summary.campaigns[0], status: 'sending' };
  await click(buttons(s.panel(), 'Start')[0]);
  assert.equal(running().length, 1);
  be.asked();
  await s.open('templates');
  assert.equal(running().length, 1, 'the old screen’s timer is still set…');
  be.asked();
  await running()[0].fn();
  assert.deepEqual([running().length, be.asked()], [0, []], '…and ends itself at its next beat, asking nothing; the Templates tab has no figures to refresh');

  // The Campaigns tab and one campaign refresh from their own routes.
  await s.open('campaigns');
  be.asked();
  await running()[0].fn();
  assert.deepEqual(be.asked(), ['GET /outreach/campaigns']);
  be.data.campaign.campaign = { ...be.data.campaign.campaign, status: 'sending' };
  await s.open('campaigns', 6);
  be.asked();
  await running().at(-1).fn();
  assert.deepEqual(be.asked(), ['GET /outreach/campaigns/6']);
  s.screen.connected = false;
  for (const timer of running()) await timer.fn();
  assert.deepEqual(running(), []);

  // No campaign sending, no timer at all.
  const quiet = backend('tapelark');
  quiet.data.summary.campaigns = quiet.data.summary.campaigns.filter((c) => c.status !== 'sending');
  await (await site(quiet)).open('overview');
  assert.deepEqual(running(), []);
});

// --- small rules -----------------------------------------------------------------------

test('a contact edit sends only the fields that changed; ids keep the type the backend gave them', () => {
  const contact = { id: 41, firstName: 'Jo', template: 'press', language: 'en', note: null, tags: ['wave-1'] };
  assert.deepEqual(contactChanges(contact, { firstName: 'Jo', template: 'press', language: 'en', note: '', tags: 'wave-1' }), {});
  assert.deepEqual(contactChanges(contact, { firstName: '', template: '', language: 'de', note: ' met at IFA ', tags: '' }), { firstName: '', template: '', language: 'de', note: 'met at IFA', tags: [] },
    'an empty text clears a field; an empty tag list clears the tags');
  assert.deepEqual(contactChanges(contact, { firstName: 'Jo', template: 'press', language: '', note: '', tags: 'wave-1' }), {}, 'a language is never cleared');
  assert.deepEqual([contactRef(''), contactRef(' 42 '), contactRef('01JDQ7ZK3M')], [null, 42, '01JDQ7ZK3M'], 'no contact, a numeric id as a number, any other id as it is');
  assert.deepEqual([contactRef('', false), contactRef('42', false)], [null, 42]);
  assert.throws(() => contactRef('12a', false), /“12a” is not a contact number\./, 'on a backend whose ids are numbers, text is a slip of the hand and is not sent');
  assert.deepEqual([clip('abcdef', 6), clip('abc def ghi', 4), clip(null, 4)], ['abcdef', 'abc…', ''], 'a text that was cut says so');
  assert.deepEqual(campaignBody({ name: ' N ', contactIds: ['01JD', '01JE'], template: '', dailyLimit: '', onePerOutlet: false }, false),
    { name: 'N', template: null, dailyLimit: 40, onePerOutlet: false, dryRun: false, filter: { contactIds: ['01JD', '01JE'] } });
});

test('a backend whose preview and test routes sit elsewhere is reached through the paths option', async () => {
  const be = backend('tuneping');
  be.on('POST', /^\/outreach\/templates\/preview$/, () => be.json(be.data.preview));
  const s = await site(be, { paths: { preview: '/outreach/templates/preview' }, templatesHint: 'Templates are in outreach/templates/.' });
  await s.open('templates', 'follow-up');
  assert.deepEqual(be.asked().at(-1), ['POST /outreach/templates/preview', { template: 'follow-up', language: 'en', contactId: null }]);
  assert.match(text(s.panel()), /^Templates are in outreach\/templates\/\./);
});

test('a tab or a link inside the screen is followed in place: the address moves, the screen is not opened again', async () => {
  const be = backend('tuneping');
  const s = await site(be);
  const root = await s.open();
  const [tablist] = all(root).filter((el) => el.attrs.role === 'tablist');
  const tabs = tablist.children;
  const selected = () => tabs.filter((t) => t.attrs['aria-selected'] === 'true').map((t) => [text(t), t.attrs.tabindex, t.attrs.class]);
  be.asked();
  pushed.length = 0;

  // A tab: no "Loading…" over the whole screen and no second GET /outreach/summary; only what the tab itself reads.
  let prevented = 0;
  tabs[1].focus();
  await fire(tabs[1], 'click', { preventDefault() { prevented++; } });
  assert.deepEqual([prevented, pushed, location.hash], [1, ['#/outreach/contacts'], '#/outreach/contacts'], 'history.pushState: the address follows, and no hashchange asks the admin to open the screen again');
  assert.deepEqual(be.asked(), ['GET /outreach/templates', 'GET /outreach/contacts?limit=200&offset=0']);
  assert.equal(s.root(), root, 'the same screen element');
  assert.deepEqual(selected(), [['Contacts', '0', 'outreach-tab current']]);
  assert.equal(tabs[0].attrs.tabindex, '-1');
  assert.equal(s.panel().attrs['aria-labelledby'], tabs[1].attrs.id);
  assert.equal(page.activeElement, tabs[1], 'the tab pressed is still there and keeps the focus');
  assert.equal(store['www.example.test.outreach.tab'], 'contacts');
  assert.match(text(s.panel()), /4 contacts/);

  // Ctrl, Cmd, Shift or the middle button open the link in a new window: that is the browser's business.
  for (const how of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) await fire(tabs[2], 'click', { preventDefault() { prevented++; }, ...how });
  assert.deepEqual([prevented, pushed.length, be.asked(), selected()[0][0]], [1, 1, [], 'Contacts']);

  // Space opens a tab like Enter on the link (which is a click).
  await fire(tablist, 'keydown', { target: tabs[2], key: ' ', preventDefault() { prevented++; } });
  assert.deepEqual([prevented, location.hash, selected()[0][0]], [2, '#/outreach/campaigns', 'Campaigns']);
  // The Campaigns tab is drawn at once from the summary already held, then reads its list again by itself.
  assert.deepEqual(be.asked(), ['GET /outreach/campaigns']);

  // A link inside the panel: the element pressed goes away with the old panel, so the new one takes the focus, from its top.
  const scrolled = [];
  globalThis.scrollTo = (...to) => { scrolled.push(to); };
  await click(links(s.panel(), 'Wave 2: press')[0]);
  delete globalThis.scrollTo;
  assert.deepEqual([location.hash, be.asked()], ['#/outreach/campaigns/6', ['GET /outreach/campaigns/6']]);
  assert.equal(text(byTag(s.panel(), 'h2')[0]), 'Wave 2: press');
  assert.deepEqual([page.activeElement, page.activeElement.focused, scrolled], [s.panel(), { preventScroll: true }, [[0, 0]]], 'from its top, as when the admin opens a screen');
  assert.deepEqual(selected(), [['Campaigns', '0', 'outreach-tab current']]);

  // Back on the Overview: drawn from the held summary, then every figure is read again — once.
  be.data.summary.sentToday = 77;
  await fire(tabs[0], 'click');
  assert.deepEqual(be.asked().sort(), ['GET /outreach/events?limit=30', 'GET /outreach/summary']);
  assert.match(text(s.panel()), /77 \/ 2,000/);
  // Opening the tab that is open draws it again without a second history entry.
  const entries = pushed.length;
  await fire(tabs[0], 'click');
  assert.equal(pushed.length, entries);
  be.asked();

  // The admin's own Refresh draws the tab that is open now, not the one the screen was first opened on.
  await fire(tabs[4], 'click');
  be.asked();
  await click(buttons(s.screen, 'Refresh')[0]);
  assert.deepEqual(be.asked(), ['GET /outreach/summary', 'GET /outreach/suppressions?limit=1000']);
  assert.equal(all(s.root()).find((el) => el.attrs['aria-selected'] === 'true').attrs.href, '#/outreach/do-not-contact');

  // "#/outreach" with nothing after it: the remembered tab. A pasted address still goes through the admin.
  await s.open();
  assert.equal(all(s.root()).find((el) => el.attrs['aria-selected'] === 'true').attrs.href, '#/outreach/do-not-contact');
  await s.open('contacts', 'hold');
  assert.deepEqual(be.asked().at(-1), 'GET /outreach/contacts?status=hold&limit=200&offset=0');

  // A browser without history.pushState: the hash is set, and the admin opens the screen again as for any address.
  const { history } = globalThis;
  delete globalThis.history;
  try {
    const before = s.root();
    be.asked();
    await fire(all(before).filter((el) => el.attrs.role === 'tab')[3], 'click');
    assert.deepEqual([location.hash, be.asked(), s.root()], ['#/outreach/templates', [], before]);
  } finally { globalThis.history = history; }
});

test('one refresh at a time, in the order asked: an action’s refresh waits for the timer’s, and the last asked is the last drawn', async () => {
  const log = [];
  const gates = [];
  const run = inTurn((name) => { log.push(`ask ${name}`); return new Promise((resolve) => { gates.push(() => { log.push(`draw ${name}`); resolve(name); }); }); });
  assert.equal(run.busy, false);
  const timer = run('timer'), action = run('action');
  assert.equal(run.busy, true);
  await settle();
  assert.deepEqual(log, ['ask timer'], 'the second is not sent while the first is out');
  gates.shift()();
  assert.equal(await timer, 'timer');
  await settle();
  assert.deepEqual(log, ['ask timer', 'draw timer', 'ask action']);
  gates.shift()();
  assert.equal(await action, 'action');
  assert.deepEqual([log.at(-1), run.busy], ['draw action', false]);
  const failing = inTurn(async (fail) => { if (fail) throw new Error('down'); return 'up'; });
  await assert.rejects(failing(true), /down/);
  assert.equal(await failing(false), 'up', 'a failed call does not block the next');

  // In the screen: the timer's answer is held back, the owner presses Pause, and the table ends on what the backend says now.
  intervals.length = 0;
  const be = backend('tuneping');
  const s = await site(be);
  await s.open('campaigns');
  be.asked();
  const status = () => rowsOf(byClass(s.panel(), 'outreach-table')[0]).find((r) => r[0] === 'Wave 2: press')[1];
  let release = null, out = 0, most = 0;
  be.on('GET', /^\/outreach\/campaigns$/, async () => {
    most = Math.max(most, ++out);
    const answer = be.json({ items: be.data.summary.campaigns.map((c) => ({ ...c })) }); // what the backend knows when asked
    if (!release) await new Promise((resolve) => { release = resolve; });
    out--;
    return answer;
  });
  be.on('POST', /^\/outreach\/campaigns\/6\/pause$/, () => { be.data.summary.campaigns[1] = { ...be.data.summary.campaigns[1], status: 'paused' }; return be.json(null, 204); });
  const beat = running()[0].fn(); // asks, and is held
  await settle();
  const pause = click(buttons(s.panel(), 'Pause')[0]);
  await settle();
  assert.deepEqual(be.asked(), ['GET /outreach/campaigns', ['POST /outreach/campaigns/6/pause', {}]], 'the refresh after Pause has not been sent yet');
  await running()[0].fn();
  assert.deepEqual(be.asked(), [], 'and a beat meanwhile asks nothing');
  release();
  await beat; await pause; await settle();
  assert.deepEqual(be.asked(), ['GET /outreach/campaigns']);
  assert.equal(most, 1, 'never two refreshes out together');
  assert.equal(status(), 'paused', 'the older answer (sending) did not land on top of the newer');
});

test('the refresh draws the whole Overview from one summary — deliverability, its alert, the warnings — and leaves the page where it is', async () => {
  intervals.length = 0;
  const be = backend('tuneping');
  const s = await site(be);
  await s.open('overview');
  be.asked();
  const tileOf = (label) => text(byClass(s.panel(), 'stat').find((el) => text(byClass(el, 'stat-label')[0]) === label));
  const box = () => byClass(s.panel(), 'outreach-box').map((el) => [el.attrs.role, text(el)]);
  assert.match(tileOf('Bounces'), /^2\.6 %Bounces.*6 of 229 emails bounced/);
  assert.deepEqual(box(), []);
  assert.equal(rowsOf(byClass(s.panel(), 'outreach-table')[0]).length, 2);
  // Every region the timer draws again is taken out of the admin's live region, or a screen reader would read the tab out every 30 seconds.
  for (const el of [byClass(s.panel(), 'outreach-next')[0], ...byClass(s.panel(), 'outreach-table'), ...byClass(s.panel(), 'stats')]) {
    let quiet = false;
    for (let x = el; x; x = x.parent) quiet ||= x.attrs['aria-live'] === 'off';
    assert.ok(quiet, `<${el.tag} class="${el.attrs.class}"> is inside aria-live="off"`);
  }
  const details = byTag(s.panel(), 'details')[0];
  assert.equal(details.attrs.open, undefined);
  details.open = true; // the owner opened "Whole mail account"

  // While the campaign sends, bounces come in.
  Object.assign(be.data.summary, { last30: { ...be.data.summary.last30, sent: 229, bounced: 40 },
    settings: { ...be.data.summary.settings, warnings: ['The bounce topic has not confirmed its subscription.'] },
    deliverability: { ...be.data.summary.deliverability, outreach: [...be.data.summary.deliverability.outreach, { date: '2026-12-01', sent: 60, bounced: 34, complained: 0 }] } });
  be.data.events.items.unshift({ ...be.data.events.items[0], email: 'new@gone.example' });
  const pause = buttons(s.panel(), 'Pause')[0];
  pause.focus();
  await running()[0].fn();
  assert.deepEqual(be.asked(), ['GET /outreach/summary', 'GET /outreach/events?limit=30']);
  assert.match(tileOf('Bounced'), /^40Bounced/, 'the Last 30 days tile');
  assert.match(tileOf('Bounces'), /^17\.5 %Bounces.*40 of 229 emails bounced/, '…and the Deliverability tile beside it are of the same age');
  assert.deepEqual(box(), [[undefined, 'Worth knowingThe bounce topic has not confirmed its subscription.'],
    ['alert', 'Bounce rate 17.5 % (Tuneping outreach) — at the 10 % limit: Amazon may pause sending for everything on the account. Pause the campaigns and clean the list.']],
  'the one alert that tells the owner to pause appears by itself');
  assert.deepEqual(rowsOf(byClass(s.panel(), 'outreach-table')[0])[0], ['2026-12-01', '60', '34', '0', '56.7 %']);
  assert.equal(rowsOf(byClass(s.panel(), 'outreach-table').at(-1))[0][2], 'new@gone.example', 'what bounced is read again too');
  assert.equal(byTag(s.panel(), 'details')[0].attrs.open, '', 'the account block the owner opened is still open');
  assert.notEqual(byTag(s.panel(), 'details')[0], details);
  assert.deepEqual([page.activeElement, page.activeElement.focused], [buttons(s.panel(), 'Pause')[0], { preventScroll: true }], 'the focus is kept, and the page is not scrolled to it');
  // Whatever was focused in a region that is drawn again gets the focus back: also the account block's own summary, and a link in “Next step”.
  for (const find of [() => byTag(s.panel(), 'summary')[0], () => links(s.panel(), 'Send a test')[0], () => links(s.panel(), 'Build a campaign')[0], () => links(s.panel(), 'See progress')[0]]) {
    const was = find();
    was.focus();
    await running()[0].fn();
    assert.deepEqual([find() !== was, page.activeElement === find(), find().focused], [true, true, { preventScroll: true }]);
  }
  be.asked();

  // The same alert drawn again 30 seconds later is not news: it keeps its box and is not read out a second time.
  await running()[0].fn();
  assert.deepEqual(box().map(([role]) => role), [undefined, undefined]);
  // A campaign that paused itself is said, once, in a toast.
  be.data.summary.campaigns[1] = { ...be.data.summary.campaigns[1], status: 'paused', pausedReason: 'Bounce rate 17.5 % (the limit is 11 %).' };
  s.toasts.length = 0;
  await running()[0].fn();
  assert.deepEqual(s.toasts, ['error: “Wave 2: press” was paused: Bounce rate 17.5 % (the limit is 11 %).']);

  // A failed re-read of the events leaves the table as it was.
  be.data.summary.campaigns[0] = { ...be.data.summary.campaigns[0], status: 'sending' };
  await click(buttons(s.screen, 'Refresh')[0]);
  be.on('GET', /^\/outreach\/events/, () => be.json({ error: 'busy' }, 500));
  await running().at(-1).fn();
  assert.equal(rowsOf(byClass(s.panel(), 'outreach-table').at(-1))[0][2], 'new@gone.example');
});

test('a backend whose contact ids are text: the Contact number box takes them once the list has shown one, or the address carried one', async () => {
  const be = backend('tuneping');
  be.data.contacts.items = be.data.contacts.items.map((c, i) => ({ ...c, id: `01JDQ7ZK3M${i}` }));
  const s = await site(be);
  await s.open('templates', 'press-tech', 'en', '01JDQ7ZK3M0'); // a reload of a contact's Preview link: the address is trusted
  assert.deepEqual(be.asked().at(-1), ['POST /outreach/preview', { template: 'press-tech', language: 'en', contactId: '01JDQ7ZK3M0' }]);
  await s.open('contacts');
  await s.open('templates');
  control(s.panel(), 'Contact number').value = '01JDQ7ZK3M1';
  be.asked();
  await click(buttons(s.panel(), 'Preview')[0]);
  assert.deepEqual(be.asked(), [['POST /outreach/preview', { template: 'press-tech', language: 'en', contactId: '01JDQ7ZK3M1' }]]);
});

test('Contacts: Previous and Next are also under a long list; a refusal is said under the contact’s row; a cut note says so', async () => {
  const be = backend('tapelark');
  be.data.contacts.total = 450;
  be.data.contacts.items[0].note = 'x'.repeat(109) + ' and then some more';
  const s = await site(be);
  await s.open('contacts');
  be.asked();
  assert.equal(buttons(s.panel(), 'Next').length, 2, 'above the list and under it');
  assert.equal(buttons(s.panel(), 'Previous').length, 0);
  assert.match(text(s.panel()), /450 contacts · showing 1–200/);
  assert.match(text(s.panel()), /Showing 1–200 of 450Next$/, 'the last thing on the tab');
  assert.equal(text(byClass(s.panel(), 'outreach-note')[0]), `${'x'.repeat(109)}…`);
  assert.equal(byTag(byClass(s.panel(), 'outreach-table')[0], 'th')[1].children[0], 'Priority', 'the column says what it is: on a phone its name is the label of the value');

  await click(buttons(s.panel(), 'Next')[1]);
  assert.deepEqual(be.asked(), ['GET /outreach/contacts?limit=200&offset=200']);
  assert.deepEqual([text(page.activeElement), page.activeElement.focused], ['450 contacts · showing 201–400', { preventScroll: false }], 'the focus and the page go to the top of the new page of the list');
  assert.deepEqual([buttons(s.panel(), 'Previous').length, buttons(s.panel(), 'Next').length], [2, 2]);
  await click(buttons(s.panel(), 'Next')[0]);
  assert.deepEqual([buttons(s.panel(), 'Previous').length, buttons(s.panel(), 'Next').length], [2, 0]);
  be.data.contacts.total = 4;
  await click(buttons(s.panel(), 'Previous')[1]);
  await click(buttons(s.panel(), 'Previous')[0]);
  assert.deepEqual([buttons(s.panel(), 'Previous').length, buttons(s.panel(), 'Next').length], [0, 0], 'one page: no pager, above or under');
  assert.doesNotMatch(text(s.panel()), /Showing/);

  // The backend refuses a change: its words appear under that contact's row, not a screen away.
  be.on('POST', /^\/outreach\/contacts\/42$/, () => be.json({ error: 'That address is on the do-not-contact list.' }, 409));
  page.activeElement = null;
  await click(buttons(s.panel(), 'Release')[0]);
  const shown = byClass(s.panel(), 'outreach-detail').filter((tr) => !tr.hidden);
  assert.deepEqual(shown.map((tr) => text(tr)), ['That address is on the do-not-contact list.']);
  assert.equal(byTag(byClass(s.panel(), 'outreach-table')[0], 'tr').indexOf(shown[0]), 4, 'the line under the second contact');
  assert.equal(s.problem(), '');
  assert.equal(page.activeElement, buttons(s.panel(), 'Release')[0], 'the keyboard is back on the button');
  // After Cancel in the dialog the browser still names the dialog's own button, in a dialog already closed and about to be removed: that is nowhere too.
  s.answers.push(false);
  page.activeElement = { closest: (selector) => (selector === 'dialog:not([open])' ? {} : null) };
  await click(buttons(s.panel(), 'Stop')[0]);
  assert.equal(page.activeElement, buttons(s.panel(), 'Stop')[0], 'also after Cancel in the dialog');
  // Focus that is somewhere real (the owner moved on while the backend was answering) is left alone.
  const elsewhere = control(s.panel(), 'Search');
  elsewhere.focus();
  s.answers.push(false);
  await click(buttons(s.panel(), 'Stop')[0]);
  assert.equal(page.activeElement, elsewhere);
});
