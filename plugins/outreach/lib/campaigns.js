// plugins/outreach/lib/campaigns.js — the campaign table (shared with the
// Overview), the Campaigns tab with its "New campaign" form, and one campaign
// with every message (#/outreach/campaigns/<id>).

import { OPEN, PRIORITIES, num, pct, shown, bounceLevel, when, href, campaignBody, groupKeys, languagesOf, templateKeys } from './core.js';
import { focusKeeper } from './ui.js';

const sendingNow = (items) => items.some((c) => c.status === 'sending');

/**
 * What the admin's dialog asks before an action that sends emails or drops
 * them. Pause asks nothing. The dialog's own way out is a button named
 * "Cancel", so the question about cancelling a campaign avoids that word.
 */
const ASK = {
  start: (c, hours) => [`Start “${c.name}”?`, { label: 'Start', detail: `${num(c.queued)} emails will go out, at most ${num(c.dailyLimit)} a day${hours ? ` (${hours})` : ''}.` }],
  resume: (c) => [`Resume “${c.name}”?`, { label: 'Resume', detail: `Its ${num(c.queued)} queued emails go out again, at most ${num(c.dailyLimit)} a day. What has bounced or complained so far counts as seen: it will not pause again for the same reports.` }],
  cancel: (c) => [`Drop the rest of “${c.name}”?`, { danger: true, label: c.queued ? `Drop ${num(c.queued)} ${c.queued === 1 ? 'email' : 'emails'}` : 'Close the campaign',
    detail: `Its ${num(c.queued)} queued emails will never be sent, and the campaign is closed as cancelled. This cannot be undone.` }],
};
const DONE = { start: 'Started', resume: 'Resumed', pause: 'Paused', cancel: 'Cancelled' };
/** Where the focus goes once the row is drawn again: the button that took the place of the one pressed. */
const AFTER = { start: 'pause', resume: 'pause', pause: 'resume', cancel: 'name' };

/**
 * Start, resume, pause or cancel a campaign. Resolves true when it happened,
 * false when the owner said no; a refusal by the backend (409: there are
 * blockers, or the campaign is not in that state) is thrown with its reason.
 * Resume is the same route as start: the backend takes a paused campaign there.
 */
export async function campaignAction(app, c, what) {
  const ask = ASK[what]?.(c, app.summary?.settings?.hours);
  if (ask && !(await app.confirm(...ask))) return false;
  await app.call(`/outreach/campaigns/${encodeURIComponent(c.id)}/${what === 'resume' ? 'start' : what}`, {});
  app.toast(`${DONE[what]} “${c.name}”.`, 'success');
  return true;
}

/** The focus keys to try after `what` was done to campaign `c`. */
export const focusAfter = (c, what) => [`campaign:${c.id}:${AFTER[what]}`, `campaign:${c.id}:name`];

/**
 * What a campaign did by itself since its figures were last read, said in a
 * toast: the tables that redraw every 30 seconds are silent to a screen
 * reader, and a campaign that paused itself is the one thing worth hearing.
 */
export function sayChanges(app, before, after) {
  for (const c of after) {
    const was = before.find((x) => x.id === c.id);
    if (was?.status !== 'sending' || c.status === 'sending') continue;
    if (c.status === 'paused') app.toast(`“${c.name}” was paused: ${c.pausedReason || 'no reason was recorded.'}`, 'error');
    else if (c.status === 'done') app.toast(`“${c.name}” has sent everything.`, 'success');
    else app.toast(`“${c.name}” is now ${c.status}.`);
  }
}

/**
 * One row per campaign, with only the buttons its status allows:
 * draft → Start, Cancel campaign; sending → Pause, Cancel campaign;
 * paused → Resume, Cancel campaign; done and cancelled → none.
 * `keeper` is the region's focusKeeper. What the backend said when it refused
 * an action (a 409 on Start) is shown in the line under that campaign's row and
 * kept in app.refused, so it is still there after the table is drawn again.
 */
export function campaignTable(app, items, keeper) {
  const { h, table, drawer, actions, link, field, smallForm } = app;
  const button = (c, d, what, label, cls) => keeper.mark(`campaign:${c.id}:${what}`, h('button', { type: 'button', class: cls || null, 'aria-label': `${label} ${c.name}`,
    onclick: (e) => app.busy(e.target, async () => { if (await campaignAction(app, c, what)) await app.changed(focusAfter(c, what)); },
      (text) => { text ? app.refused.set(c.id, text) : app.refused.delete(c.id); d.say(text); }) }, label));

  /** "12/40 Change": the daily limit, changed in a fold-out line under the row instead of a prompt(). */
  const today = (c, d) => {
    if (!OPEN.includes(c.status)) return `${num(c.sentToday)}/${num(c.dailyLimit)}`;
    const input = h('input', { type: 'number', min: '1', max: '5000', step: '1', inputmode: 'numeric', value: String(c.dailyLimit), class: 'outreach-short' });
    const opener = keeper.mark(`campaign:${c.id}:limit`, h('button', { type: 'button', class: 'linklike', 'aria-label': `Change the daily limit of ${c.name}` }, 'Change'));
    const close = () => { d.close(); opener.focus(); };
    opener.addEventListener('click', () => {
      d.open(smallForm({ title: `Daily limit of ${c.name}`, close,
        controls: field(`Emails a day for “${c.name}” (1 to 5,000). All campaigns together stay under the backend’s own daily cap.`, input),
        run: async () => {
          const n = Number(input.value);
          if (!Number.isInteger(n) || n < 1 || n > 5000) throw new Error('A daily limit is a whole number from 1 to 5,000.');
          await app.call(`/outreach/campaigns/${encodeURIComponent(c.id)}/limit`, { dailyLimit: n });
          app.toast(`“${c.name}” now sends at most ${num(n)} a day.`, 'success');
          await app.changed([`campaign:${c.id}:limit`]);
        } }));
      input.focus();
    });
    return h('span', { class: 'outreach-today' }, `${num(c.sentToday)}/${num(c.dailyLimit)} `, opener);
  };

  return table(['Campaign', 'Status', '#Queued', '#Sent', '#Delivered', '#Bounced', '#Bounce rate', '#Complaints', '#Failed', '#Today', '~Actions'],
    items.map((c) => {
      const d = drawer(keeper);
      d.say(app.refused.get(c.id));
      const rate = pct(c.bounced, c.sent), level = bounceLevel(rate);
      return { drawer: d, cells: [
        keeper.mark(`campaign:${c.id}:name`, link(href('campaigns', c.id), c.name)),
        [c.status, c.pausedReason ? h('div', { class: 'muted' }, c.pausedReason) : null],
        num(c.queued), num(c.sent), num(c.delivered), num(c.bounced),
        h('span', { class: level ? `rate-${level}` : null }, shown(rate)),
        num(c.complained), num(c.failed), today(c, d),
        actions(c.status === 'draft' ? button(c, d, 'start', 'Start', 'primary') : null,
          c.status === 'paused' ? button(c, d, 'resume', 'Resume', 'primary') : null,
          c.status === 'sending' ? button(c, d, 'pause', 'Pause') : null,
          OPEN.includes(c.status) ? button(c, d, 'cancel', 'Cancel campaign', 'danger') : null),
      ] };
    }), 'No campaigns yet. Build one on the Campaigns tab.', 'wide');
}

/** The line under a campaign table that says the figures keep themselves current, and since when. */
export const refreshNote = (app, items) => (sendingNow(items)
  ? app.h('p', { class: 'muted outreach-hint' }, `A campaign is sending: these figures refresh by themselves about every 30 seconds while this tab is in front. Last checked ${new Date().toLocaleTimeString()}.`)
  : null);

/** The Campaigns tab. rest: [] the list and the form; ['new'] the same with the form in focus; ['selected'] the form for the contacts ticked on the Contacts tab; [id] one campaign. */
export function campaigns(app, summary, rest) {
  const [arg] = rest;
  if (arg !== undefined && arg !== 'new' && arg !== 'selected') return campaignDetail(app, arg);
  const { h, put, notice, table, field, select, fill, checks, link } = app;
  const { cfg, state } = app;
  const keeper = focusKeeper();
  let items = summary.campaigns || [];
  const listBox = h('div', { 'aria-live': 'off' }); // redrawn by the refresh timer: see overview.js
  const paint = (prefer) => keeper.redraw(() => put(listBox, campaignTable(app, items, keeper), refreshNote(app, items)), prefer);
  paint();

  // --- New campaign ---
  const picked = arg === 'selected' && state.selected?.length ? state.selected : null;
  const inUse = groupKeys(summary.contacts?.byTemplate);
  const name = h('input', { type: 'text', size: '40', maxlength: '200', placeholder: 'Wave 1', required: '' });
  const tags = h('input', { type: 'text', size: '30', value: cfg.defaultTags });
  const excludeTags = h('input', { type: 'text', size: '30', value: cfg.defaultExcludeTags });
  const statuses = checks('Status', ['new', 'contacted'], ['new'], 'On hold, replied, bounced and unsubscribed contacts are never picked.');
  const templates = checks('Templates', inUse, [], 'None ticked means every template.');
  const priorities = checks('Priority', PRIORITIES, [], 'None ticked means every priority.');
  let languages = checks('Language', languagesOf(summary, null), [], 'None ticked means every language.');
  const languageBox = h('div', {}, languages.el);
  const fixed = select(inUse, '', 'each contact’s own');
  const dailyLimit = h('input', { type: 'number', min: '1', max: '5000', step: '1', inputmode: 'numeric', value: String(cfg.dailyLimit), class: 'outreach-short' });
  const onePerOutlet = h('input', { type: 'checkbox', checked: '' });
  // Every template and language the backend has, once it has said so (the summary knows only the templates contacts already use).
  app.catalog().then((catalog) => {
    fill(fixed, templateKeys(summary, catalog), fixed.value, 'each contact’s own');
    languages = checks('Language', languagesOf(summary, catalog), languages.values(), 'None ticked means every language.');
    put(languageBox, languages.el);
  }).catch(() => { /* the lists from the summary stay */ });

  const body = (dryRun) => campaignBody({ name: name.value, contactIds: picked, tags: tags.value, excludeTags: excludeTags.value, statuses: statuses.values(),
    templates: templates.values(), priorities: priorities.values(), languages: languages.values(), template: fixed.value, dailyLimit: dailyLimit.value, onePerOutlet: onePerOutlet.checked }, dryRun);
  const result = h('div', { role: 'status' });
  // What went wrong with either button is said here, under the buttons, where the answer would have been.
  const refusal = (text) => put(result, text ? notice(text, 'error') : null);
  const check = h('button', { type: 'button', onclick: (e) => app.busy(e.target, async () => {
    const d = await app.call('/outreach/campaigns', body(true));
    const counts = (o, flip) => Object.entries(o || {}).map(([k, v]) => (flip ? `${v} ${k}` : `${k} ${v}`)).join(' · ');
    const sample = d.sample || [];
    put(result,
      h('p', {}, h('strong', {}, `${num(d.total)} contacts`), ' would be queued. ', [counts(d.byTemplate), counts(d.byLanguage)].filter(Boolean).join(' — ')),
      Object.keys(d.skipped || {}).length ? h('p', { class: 'muted' }, 'Left out: ', counts(d.skipped, true)) : null,
      table(['Priority', cfg.outlet, 'Address', 'Template', 'Language'], sample.map((x) => [x.priority || '', x.outlet || x.name || '', x.email, x.template, x.language]), 'Nobody matches.'),
      d.total > sample.length ? h('p', { class: 'muted' }, `The first ${sample.length} in sending order.`) : null);
  }, refusal) }, 'Check who gets it');
  const create = h('button', { type: 'button', class: 'primary', onclick: (e) => app.busy(e.target, async () => {
    if (!name.value.trim()) { name.focus(); throw new Error('Give the campaign a name.'); }
    const d = await app.call('/outreach/campaigns', body(false));
    state.selected = null;
    app.toast(`Draft created with ${num(d.queued)} emails. Send yourself a test from Templates, then start it here.`, 'success');
    app.go(href('campaigns', d.id));
  }, refusal) }, 'Create draft');

  const form = h('form', { class: 'outreach-form', 'aria-labelledby': 'outreach-new-campaign', onsubmit: (e) => e.preventDefault() },
    field('Name', name),
    picked
      ? h('p', {}, `${num(picked.length)} selected contacts. `, link(href('campaigns', 'new'), 'Choose by tags and status instead'))
      : [field('Contacts with any of these tags (commas between; empty means any)', tags), field('…and none of these', excludeTags),
        statuses.el, templates.el, priorities.el, languageBox],
    field('Send everyone this template instead of their own (for a follow-up)', fixed),
    field('At most this many a day', dailyLimit),
    h('label', { class: 'outreach-check' }, onePerOutlet, `Only one person per ${cfg.outletLower}`));
  if (arg === 'new' || picked) setTimeout(() => name.focus(), 0);

  return {
    el: h('div', {}, h('h2', {}, 'Campaigns'), listBox,
      h('h2', { id: 'outreach-new-campaign' }, 'New campaign'),
      arg === 'selected' && !picked ? notice('The selection was lost when the page was loaded again. Tick the contacts on the Contacts tab once more, or choose by tags below.') : null,
      h('p', { class: 'muted' }, 'A campaign queues one email per contact, and a draft sends nothing until you start it. Never queued: addresses on the do-not-contact list, contacts queued in another open campaign, contacts who already got that template.'),
      form, h('p', { class: 'update-actions' }, check, create), result),
    fromSummary: true,
    sending: () => sendingNow(items),
    idle: () => !keeper.open,
    refresh: async (prefer) => {
      const before = items;
      items = (await app.call('/outreach/campaigns'))?.items || [];
      app.summary.campaigns = items; // the summary held for the other tabs stays in step
      paint(prefer);
      if (!prefer) sayChanges(app, before, items);
    },
  };
}

/** One campaign: its row, with its buttons, and every message. */
function campaignDetail(app, id) {
  const { h, put, notice, table, cell, link } = app;
  const keeper = focusKeeper();
  const out = h('div', { 'aria-live': 'off' }, notice('Loading…')); // redrawn by the refresh timer: see overview.js
  let campaign = null;
  const back = () => h('p', {}, link(href('campaigns'), '← All campaigns'));
  const load = async (prefer) => {
    const d = await app.call(`/outreach/campaigns/${encodeURIComponent(id)}`);
    const before = campaign;
    campaign = d.campaign;
    if (Array.isArray(app.summary.campaigns)) app.summary.campaigns = app.summary.campaigns.map((c) => (c.id === campaign.id ? campaign : c));
    if (before && !prefer) sayChanges(app, [before], [campaign]);
    keeper.redraw(() => put(out, back(), h('h2', {}, campaign.name),
      campaignTable(app, [campaign], keeper), refreshNote(app, [campaign]),
      h('h3', {}, 'Messages'),
      table(['Address', app.cfg.outlet, 'Template', 'Status', 'Sent', 'Delivered', 'Note'],
        (d.messages || []).map((m) => [m.email, m.outlet || m.name || '', `${m.template} ${m.language}`,
          [m.status, m.contactStatus && m.contactStatus !== 'contacted' && m.contactStatus !== 'new' ? h('div', { class: 'muted' }, `contact: ${m.contactStatus}`) : null],
          when(m.sentAt), when(m.deliveredAt), cell(m.error || '', 'muted')]),
        'No messages.')), prefer);
  };
  load().then(() => app.watch()).catch((error) => put(out, back(), notice(error.status === 404 ? 'There is no such campaign (any more).' : error.message, 'error')));
  return { el: out, sending: () => campaign?.status === 'sending', idle: () => !keeper.open, refresh: load };
}
