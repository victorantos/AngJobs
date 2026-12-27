import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { adminScreens } from '../lib/plugins.js';
import applications, { findEmails, safeHref } from '../plugins/job-applications/admin.js';

const manifest = JSON.parse(fs.readFileSync(new URL('../plugins/job-applications/plugin.json', import.meta.url), 'utf8'));

test('the plugin contributes an Applications admin screen its module exports', () => {
  assert.deepEqual(adminScreens([{ name: 'job-applications', dir: 'plugins/job-applications', manifest, options: {} }]), [
    { plugin: 'job-applications', module: '/plugins/job-applications/admin.js', id: 'applications', label: 'Applications' },
  ]);
  assert.equal(typeof applications.screens.applications, 'function');
});

test('findEmails reads plain, mailto and obfuscated addresses from an HN body', () => {
  assert.deepEqual(findEmails('Apply: <a href="mailto:hiring@foo.io">us</a> or jobs [at] acme [dot] com'), ['hiring@foo.io', 'jobs@acme.com']);
  assert.deepEqual(findEmails('reach alice at bar dot co dot uk. Senior Engineer at Stripe.'), ['alice@bar.co.uk']);
  assert.deepEqual(findEmails('bob(at)baz.dev &#x2F; dan&#x40;qux.ai.'), ['bob@baz.dev', 'dan@qux.ai']);
});

test('findEmails skips placeholders and the site itself, and finds nothing in prose', () => {
  assert.deepEqual(findEmails('you@example.com or hello@angjobs.com'), []);
  assert.deepEqual(findEmails('Berlin at our office, onsite'), []);
  assert.deepEqual(findEmails('Same: A@B.io, a@b.io'), ['a@b.io']);
});

test('safeHref links ordinary job pages and HN posts unchanged', () => {
  for (const url of ['https://angjobs.com/jobs/acme-senior-engineer/', 'https://news.ycombinator.com/item?id=42424242']) assert.equal(safeHref(url), url);
  assert.equal(safeHref('  HTTPS://angjobs.com/jobs/acme/\n'), 'https://angjobs.com/jobs/acme/');
});

test('safeHref refuses javascript: and data: URLs however they are disguised', () => {
  for (const url of [
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', '  javascript:alert(1)', '\n\tjavascript:alert(1)', '\u0000\u0001javascript:alert(1)',
    'java\tscr\nipt:alert(1)', 'javascript://angjobs.com/jobs/acme/%0aalert(1)', 'javascript:"https://angjobs.com/jobs/acme/"',
    'data:text/html,<script>alert(1)</script>', 'DATA:text/html;base64,PHNjcmlwdD4=', ' \u0001data:text/html,x', 'blob:https://angjobs.com/x', 'vbscript:x',
  ]) assert.equal(safeHref(url), null, JSON.stringify(url));
});

test('safeHref refuses http:, relative, malformed, empty and missing values', () => {
  for (const url of ['http://angjobs.com/jobs/acme/', '/jobs/acme/', '//angjobs.com/jobs/acme/', 'jobs/acme', 'angjobs.com/jobs/acme/', 'https://', '#', '', '   ', null, undefined]) {
    assert.equal(safeHref(url), null, JSON.stringify(url));
  }
});

// --- the screen itself, against just enough of a browser ------------------------

/** Just enough of an element for the screen's el(), with its tree inspectable. */
function fakeElement(tag) {
  const node = { tag, attrs: {}, children: [], listeners: {},
    setAttribute(k, v) { node.attrs[k] = String(v); }, addEventListener(type, fn) { node.listeners[type] = fn; },
    append(...c) { node.children.push(...c); }, replaceChildren(...c) { node.children = c; },
    focus() {}, showModal() {} };
  return node;
}
const all = (node) => (node && typeof node === 'object' ? [node, ...node.children.flatMap(all)] : []);
const text = (node) => (node && typeof node === 'object' ? node.children.map(text).join('') : String(node ?? ''));
const hrefs = (node) => all(node).filter((n) => n.tag === 'a').map((n) => n.attrs.href);
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };

/** Open the inbox on one application, then its forward dialog. */
async function openInbox(item) {
  const body = fakeElement('body');
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.document = { head: fakeElement('head'), body, createElement: fakeElement, getElementById: () => null };
  globalThis.fetch = async () => new Response('', { status: 404 }); // the job isn't in the static API
  const items = [{ id: 1, status: 'new', name: 'Ada', email: 'ada@example.org', createdAt: '2026-12-01T10:00:00Z', ...item }];
  const root = applications.screens.applications({ options: {}, apiFetch: async () => new Response(JSON.stringify({ items, counts: {}, from: 'jobs@example.org' })) });
  await settle();
  const card = all(root).find((n) => n.tag === 'article');
  all(card).find((n) => n.tag === 'button' && text(n) === 'Forward…').listeners.click();
  await settle();
  return { card, dialog: body.children[0] };
}

test('the inbox links https job and HN URLs on the card and in the forward dialog', async () => {
  const [jobUrl, sourceUrl] = ['https://angjobs.com/jobs/acme/', 'https://news.ycombinator.com/item?id=1'];
  const { card, dialog } = await openInbox({ jobTitle: 'Engineer', jobUrl, sourceUrl });
  assert.deepEqual(hrefs(card), [jobUrl, 'mailto:ada@example.org', sourceUrl]);
  assert.deepEqual(hrefs(dialog), [sourceUrl]);
});

test('the inbox shows any other submitted URL as text, never as a link', async () => {
  const [jobUrl, sourceUrl] = [' JavaScript:alert(1)', 'http://news.ycombinator.com/item?id=1'];
  const { card, dialog } = await openInbox({ jobTitle: 'Engineer', jobUrl, sourceUrl });
  assert.deepEqual(hrefs(card), ['mailto:ada@example.org']);
  assert.deepEqual(hrefs(dialog), []);
  for (const shown of [`Engineer — ${jobUrl}`, sourceUrl]) assert.ok(text(card).includes(shown), shown);
  assert.ok(text(dialog).includes(sourceUrl));

  const untitled = await openInbox({ jobTitle: '', jobUrl, sourceUrl: '' });
  assert.equal(text(all(untitled.card).find((n) => n.tag === 'h2')), jobUrl);
});
