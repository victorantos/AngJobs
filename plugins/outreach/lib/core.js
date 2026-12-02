// plugins/outreach/lib/core.js — what the Outreach screen decides without a
// page in front of it: the options, the route, "what do I do next", which
// languages there are, how an import file is read, when to refresh. No DOM and
// no network here, so every rule in this file is tested directly
// (tests/outreach.test.js).

export const STATUSES = ['new', 'hold', 'contacted', 'replied', 'bounced', 'complained', 'unsubscribed'];
export const PRIORITIES = ['A', 'B', 'C'];
export const TABS = [['overview', 'Overview'], ['contacts', 'Contacts'], ['campaigns', 'Campaigns'], ['templates', 'Templates'], ['do-not-contact', 'Do not contact']];
/** A campaign in one of these can still send: its limit can change and it can be cancelled. */
export const OPEN = ['draft', 'sending', 'paused'];
/** Contacts per page of the list. */
export const PAGE = 200;

export const num = (n) => Number(n || 0).toLocaleString('en-US');
/** A share in percent, or null when nothing was sent. */
export const pct = (part, whole) => (whole ? (100 * (part || 0)) / whole : null);
export const shown = (p, digits = 1) => (p == null ? '—' : `${p.toFixed(digits)} %`);
// Mailbox providers and Amazon SES alike take a sender seriously below these: a
// review at 5 % bounces or 0.1 % complaints, a possible pause at 10 % or 0.5 %.
export const bounceLevel = (p) => (p == null ? null : p >= 10 ? 'bad' : p >= 5 ? 'warn' : 'ok');
export const complaintLevel = (p) => (p == null ? null : p >= 0.5 ? 'bad' : p >= 0.1 ? 'warn' : 'ok');
export const when = (s) => { const d = new Date(s); return s && !isNaN(d) ? d.toLocaleString() : ''; };
/** "a, b ,c" → ['a', 'b', 'c']. */
export const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
/** A long text cut at `max` characters, with an ellipsis so it does not read as if it ended there. */
export const clip = (text, max) => { const t = String(text || ''); return t.length > max ? `${t.slice(0, max).trimEnd()}…` : t; };
const plural = (n, one, many) => (Number(n) === 1 ? one : many);
const strings = (value) => [...new Set((Array.isArray(value) ? value : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))];
const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/**
 * The plugin's options with their defaults filled in. `options` is ctx.options
 * (plugin.json "options" under pluginOptions.outreach, both public), `host` is
 * location.host. Nothing about one site is written anywhere else in the code.
 */
export function settings(options, siteInfo, host = '') {
  const o = object(options);
  const text = (value, fallback = '') => (typeof value === 'string' && value.trim() ? value.trim() : fallback);
  const whole = (value, fallback, max) => (Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= max ? Number(value) : fallback);
  const tags = (value) => (Array.isArray(value) ? strings(value).join(', ') : text(value));
  const outlet = text(o.outletLabel, 'Outlet');
  const domain = String(host || '').replace(/^www\./, '').replace(/:\d+$/, '');
  return {
    service: text(o.service, 'backend'),
    prefix: text(o.storagePrefix, host || 'site'),
    product: text(siteInfo?.site?.title, 'This site'),
    outlet,
    outletLower: outlet.toLowerCase(),
    defaultTags: tags(o.defaultTags),
    defaultExcludeTags: tags(o.defaultExcludeTags),
    dailyLimit: whole(o.defaultDailyLimit, 40, 5000),
    importBatch: whole(o.importBatch, 1000, 5000),
    testPlaceholder: text(o.testPlaceholder, domain.includes('.') ? `you@${domain}` : 'you@example.com'),
    templatesHint: text(o.templatesHint),
    csvColumns: object(o.csvColumns),
    features: object(o.features),
    paths: { preview: '/outreach/preview', test: '/outreach/test', ...object(o.paths) },
  };
}

/**
 * Which tab the address asks for. `path` is ctx.path (the hash after
 * "#/outreach"); `remembered` is the tab last opened, used only when the
 * address names none. → { tab, rest } where rest is what follows the tab.
 */
export function route(path, remembered = '') {
  const alias = { suppressions: 'do-not-contact' }; // the tab's id in the site-local copies of this plugin
  const tab = (id) => (TABS.some(([known]) => known === (alias[id] || id)) ? alias[id] || id : null);
  const [first, ...rest] = Array.isArray(path) ? path : [];
  if (tab(first)) return { tab: tab(first), rest };
  return { tab: tab(remembered) || 'overview', rest: [] };
}

/** `#/outreach/campaigns/42`: one encoded segment at a time, as the admin decodes them. */
export const href = (...segments) => `#/outreach${segments.filter((s) => s != null && s !== '').map((s) => `/${encodeURIComponent(String(s))}`).join('')}`;

/**
 * "Where was I, and what do I do next?", from the summary alone and in this
 * order: what blocks all sending; campaigns the backend paused; drafts waiting
 * for a test and a Start; campaigns sending; then the contacts — none at all
 * yet (import a list), or new ones no campaign has picked up. An empty list
 * means nothing is waiting.
 *
 * The summary counts contacts with status "new" and, per open campaign, the
 * emails still queued; it does not say which contacts those emails are for.
 * So the last step is exact only when no campaign is open. With open
 * campaigns it says "About" (new less queued), and when the queue is as long
 * as the list of new contacts it says only that they may already be queued:
 * a follow-up queues people who are not new, so the subtraction cannot tell.
 */
export function nextSteps(summary) {
  const s = object(summary);
  const campaigns = Array.isArray(s.campaigns) ? s.campaigns : [];
  const blockers = strings(s.settings?.blockers);
  const byStatus = object(s.contacts?.byStatus);
  const total = Number(s.contacts?.total ?? Object.values(byStatus).reduce((n, x) => n + (Number(x) || 0), 0)) || 0;
  const steps = [];
  if (blockers.length) steps.push({ kind: 'blocked', text: 'Nothing can be sent yet.', items: blockers });
  const emails = (n) => `${num(n)} ${plural(n, 'email', 'emails')}`;
  for (const c of campaigns.filter((x) => x.status === 'paused')) {
    steps.push({ kind: 'paused', campaign: c, text: `“${c.name}” is paused: ${c.pausedReason || 'no reason was recorded.'}` });
  }
  for (const c of campaigns.filter((x) => x.status === 'draft')) {
    steps.push({ kind: 'draft', campaign: c, text: `“${c.name}” is a draft. ${emails(c.queued)} queued: send yourself a test, then Start.` });
  }
  for (const c of campaigns.filter((x) => x.status === 'sending')) {
    steps.push({ kind: 'sending', campaign: c, text: `“${c.name}” is sending: ${num(c.sentToday)} of ${num(c.dailyLimit)} today, ${num(c.queued)} still queued.` });
  }
  const fresh = Number(byStatus.new) || 0;
  const queued = campaigns.filter((c) => OPEN.includes(c.status)).reduce((n, c) => n + (c.queued || 0), 0);
  if (!total) steps.push({ kind: 'import', text: 'No contacts yet. Import a list to begin.' });
  else if (fresh > queued) {
    const left = fresh - queued;
    steps.push({ kind: 'contacts', count: left, approximate: queued > 0,
      text: `${queued > 0 ? 'About ' : ''}${num(left)} new ${plural(left, 'contact is', 'contacts are')} not in any campaign yet.` });
  } else if (fresh > 0) {
    steps.push({ kind: 'contacts', count: fresh, approximate: true,
      text: `${num(fresh)} ${plural(fresh, 'contact is', 'contacts are')} new; ${plural(fresh, 'it', 'some or all of them')} may already be queued in an open campaign.` });
  }
  return steps;
}

/**
 * The languages a template may be written in, from the backend and never from
 * a list in this plugin: the summary's own `languages` when it has them, else
 * the `languages` of GET /outreach/templates, else the distinct languages of
 * the templates themselves (English first), else English.
 */
export function languagesOf(summary, templates) {
  const declared = [strings(summary?.languages), strings(templates?.languages)].find((codes) => codes.length);
  if (declared) return declared;
  const used = strings((templates?.items || []).map((t) => t?.language)).sort();
  return used.length ? [...used.filter((l) => l === 'en'), ...used.filter((l) => l !== 'en')] : ['en'];
}

/** Template keys: those of GET /outreach/templates, then any the contacts use that it did not list. */
export function templateKeys(summary, templates) {
  const inUse = (summary?.contacts?.byTemplate || []).map((t) => t?.key).filter((k) => k && k !== '—');
  return strings([...(templates?.items || []).map((t) => t?.key), ...inUse]);
}

/** The keys in `rows` ([{ key }], as the summary groups contacts), without the "—" group of contacts that have none. */
export const groupKeys = (rows) => (Array.isArray(rows) ? rows : []).map((r) => r?.key).filter((k) => k && k !== '—');

/**
 * Is an optional part of the screen on? The site's option decides when it is
 * set (true or false); otherwise the backend does (`summary.features` lists
 * it), or the data does (`seen`: e.g. a contact that carries the field).
 */
export function hasFeature(name, features, summary, seen = false) {
  const set = object(features)[name];
  if (set === true || set === false) return set;
  return strings(summary?.features).includes(name) || Boolean(seen);
}

/** The backend's own words about a failed request: `error`, else `detail`, else `title`, else `message`. */
export function errorMessage(data, status) {
  const said = [data?.error, data?.detail, data?.title, data?.message].find((x) => typeof x === 'string' && x.trim());
  return said ? said.trim() : `The backend answered ${status} without saying why.`;
}

/**
 * What the "Contact number" box holds → null (a sample contact), a number, or
 * the id as text. Text that is not all digits is an id only for a backend
 * whose ids are text (`textIds`: the screen has seen one); for any other it is
 * a slip of the hand, refused here so the backend is not asked for a contact
 * that cannot exist and the owner is not shown its answer to a different question.
 */
export function contactRef(text, textIds = true) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t);
  if (!textIds) throw new Error(`“${t}” is not a contact number. Use the number in a contact’s Preview link, or leave the box empty for a sample contact.`);
  return t;
}

/**
 * The body of POST /outreach/contacts/{id} for an edit: only the fields that
 * differ from the contact, so a backend never has a field touched that the
 * owner did not change. An empty text clears the field; tags replace the list.
 */
export function contactChanges(contact, edit) {
  const body = {};
  for (const key of ['firstName', 'template', 'language', 'note']) {
    const next = String(edit[key] ?? '').trim();
    if (next !== String(contact[key] ?? '').trim() && (key !== 'language' || next)) body[key] = next;
  }
  const tags = list(edit.tags).map((t) => t.toLowerCase());
  if (tags.join(',') !== (contact.tags || []).join(',')) body.tags = tags;
  return body;
}

/**
 * The body of POST /outreach/campaigns. `filter` is a strict object on the
 * backend (an unknown field is refused), so it carries exactly these keys:
 * the selected contacts, or the six fields of the form.
 */
export function campaignBody(form, dryRun) {
  const filter = form.contactIds
    ? { contactIds: form.contactIds }
    : { tags: list(form.tags), excludeTags: list(form.excludeTags), statuses: form.statuses, templates: form.templates, priorities: form.priorities, languages: form.languages };
  return { name: String(form.name || '').trim(), template: form.template || null, dailyLimit: Number(form.dailyLimit) || 40, onePerOutlet: Boolean(form.onePerOutlet), dryRun, filter };
}

/** [1..n] in pieces of `size`, for a backend that takes only so many per request. */
export function chunks(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// --- import -------------------------------------------------------------------

/** Contact field → the header names (lower case) a CSV may use for it. `csvColumns` adds to these. */
const COLUMNS = {
  email: ['email', 'e-mail', 'email address', 'address'],
  name: ['name'],
  firstName: ['first name', 'firstname'],
  outlet: ['outlet', 'organisation', 'organization', 'company', 'business'],
  segment: ['segment'],
  template: ['template'],
  priority: ['priority'],
  language: ['language', 'lang'],
  country: ['country'],
  genre: ['genre'],
  website: ['website', 'site'],
  source: ['source', 'email source'],
  sourceUrl: ['source url', 'sourceurl'],
  note: ['note', 'notes'],
  tags: ['tags'],
  status: ['status'],
  holdReason: ['hold reason', 'holdreason'],
  lastEpisode: ['last episode', 'lastepisode'],
};
const PREVIEW_COLUMNS = ['preview', 'preview url', 'preview site'];

/**
 * CSV or JSON text → { contacts, ignored } for POST /outreach/contacts.
 * JSON is passed on as it is ([…] or { contacts: […] }). CSV needs a header
 * row; a column is matched by its header, whatever the order, and a header
 * nothing matches is returned in `ignored` so the screen can say it was left out.
 *
 * @param {string} text
 * @param {{ columns?: object, outlet?: string, preview?: boolean }} [how]
 *   columns: extra header names per field (the csvColumns option);
 *   outlet: the site's word for the outlet column, accepted as a header too;
 *   preview: also read the per-contact preview link.
 */
export function parseImport(text, { columns = {}, outlet = '', preview = false } = {}) {
  const t = String(text || '').trim();
  if (!t) return { contacts: [], ignored: [] };
  if (t.startsWith('{') || t.startsWith('[')) {
    let data;
    try { data = JSON.parse(t); } catch (error) { throw new Error(`That looks like JSON but does not parse: ${error.message}`); }
    const contacts = Array.isArray(data) ? data : data?.contacts;
    if (!Array.isArray(contacts)) throw new Error('The JSON needs a list of contacts: […] or {"contacts": […]}.');
    return { contacts, ignored: [] };
  }
  const rows = csv(t, delimiterOf(t));
  const head = rows.shift().map((x) => x.trim().toLowerCase());
  const names = { ...COLUMNS, ...(preview ? { preview: PREVIEW_COLUMNS } : {}) };
  for (const [field, extra] of Object.entries(object(columns))) names[field] = [...(names[field] || []), ...strings([].concat(extra)).map((x) => x.toLowerCase())];
  if (outlet) names.outlet = [...names.outlet, outlet.toLowerCase()];
  const map = Object.entries(names).map(([field, accepted]) => [field, head.findIndex((x) => accepted.includes(x))]).filter(([, i]) => i >= 0);
  if (!map.some(([field]) => field === 'email')) throw new Error('The CSV needs an “Email” column in its first row.');
  const used = new Set(map.map(([, i]) => i));
  const contacts = rows.filter((r) => r.some((x) => x.trim())).map((r) => {
    const c = {};
    for (const [field, i] of map) if (r[i] != null && r[i].trim() !== '') c[field] = r[i].trim();
    if (c.tags) c.tags = c.tags.split(/[,;|]/).map((x) => x.trim()).filter(Boolean);
    if (c.lastEpisode && !/^\d{4}-\d{2}-\d{2}$/.test(c.lastEpisode)) delete c.lastEpisode;
    return c;
  });
  return { contacts, ignored: head.filter((x, i) => x && !used.has(i)) };
}

/** Comma, semicolon or tab: whichever the header row uses most outside quotes (a spreadsheet's copy is tabs; some locales export semicolons). */
function delimiterOf(text) {
  const header = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
  const count = (ch) => header.split(ch).length - 1;
  return [',', ';', '\t'].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ',');
}

/** A small CSV reader: quoted fields, doubled quotes, delimiters and line breaks inside quotes. */
export function csv(text, delimiter = ',') {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// --- auto-refresh ---------------------------------------------------------------

/**
 * `work` one call at a time, in the order asked: a call made while another is
 * out waits for it. So a refresh after an action never overlaps the timer's
 * refresh, and the answer asked for last is the one drawn last. `busy` is true
 * while any call is out or waiting.
 */
export function inTurn(work) {
  let last = Promise.resolve(), waiting = 0;
  const run = (...args) => {
    waiting++;
    last = last.catch(() => {}).then(() => work(...args)).finally(() => { waiting--; });
    return last;
  };
  Object.defineProperty(run, 'busy', { get: () => waiting > 0 });
  return run;
}

/**
 * Keep the campaign figures current while a campaign is sending, and only then.
 *
 * Every `every` ms: stop once the screen is gone (`alive` is false; it is asked
 * at each beat, not at the start, because a screen is drawn before it is shown);
 * do nothing while the browser tab is hidden or the last request is still
 * out; otherwise call `tick`. After a tick, stop when nothing is sending any
 * more. `start()` begins again (after the owner starts a campaign) and is a
 * no-op while the timer runs or nothing is sending.
 *
 * @returns {{ start(): void, stop(): void, beat(): Promise<void>, readonly active: boolean }}
 */
export function autoRefresh({ tick, sending, alive, visible = () => globalThis.document?.visibilityState !== 'hidden', every = 30000, timers = globalThis }) {
  let timer = null, out = false;
  const loop = {
    get active() { return timer !== null; },
    stop() { if (timer !== null) { timers.clearInterval(timer); timer = null; } },
    start() { if (timer === null && sending()) timer = timers.setInterval(loop.beat, every); },
    async beat() {
      if (!alive()) return loop.stop();
      if (out || !visible()) return;
      out = true;
      // A failed refresh leaves the figures as they were; one that was refused (the sign-in ran out) ends the loop.
      try { await tick(); } catch (error) { if (error?.status === 401 || error?.status === 403) loop.stop(); } finally { out = false; }
      if (!alive() || !sending()) loop.stop();
    },
  };
  loop.start();
  return loop;
}
