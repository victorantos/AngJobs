// plugins/outreach/lib/overview.js — the Overview tab: what to do next, whether
// anything is wrong, and what is running, before any table.

import { STATUSES, num, pct, shown, clip, bounceLevel, complaintLevel, when, href, nextSteps } from './core.js';
import { focusKeeper } from './ui.js';
import { campaignTable, campaignAction, focusAfter, refreshNote, sayChanges } from './campaigns.js';

/** `held`: drawn from a summary fetched earlier (a tab opened in place); the screen then calls refresh() at once. */
export function overview(app, summary, rest, held = false) {
  const { h, put, notice, tile, table, cell, actions, link } = app;
  const { cfg } = app;
  const keeper = focusKeeper();
  let s = summary;
  // An alert is read out when it appears. The same words drawn again by the next refresh are not news: they keep their box and lose the role.
  let alerted = new Set(), alerting = new Set();
  const alertOnce = (key) => { alerting.add(key); return alerted.has(key) ? null : 'alert'; };

  /** "Next step": the answer to "where was I?", from the summary alone (core.js nextSteps). */
  const nextBlock = () => {
    const steps = nextSteps(s);
    const blocked = steps.some((x) => x.kind === 'blocked');
    const open = (c, text) => keeper.mark(`next:${c.id}:open`, link(href('campaigns', c.id), text));
    /** Resume or Start from here. A refusal is said under the step; afterwards the focus stays in this block, on the campaign's link. */
    const act = (c, what, label, said) => keeper.mark(`next:${c.id}:${what}`, h('button', { type: 'button', class: 'primary', 'aria-label': `${label} ${c.name}`,
      onclick: (e) => app.busy(e.target, async () => { if (await campaignAction(app, c, what)) await app.changed([`next:${c.id}:open`, ...focusAfter(c, what)]); },
        (text) => { text ? app.refused.set(c.id, text) : app.refused.delete(c.id); put(said, text); }) }, label));
    const item = (cls, x, buttons) => {
      const said = h('span', { class: 'outreach-error outreach-refused', role: 'alert' }, app.refused.get(x.campaign.id) || '');
      return h('li', { class: cls }, h('span', {}, x.text), actions(buttons(said)), said);
    };
    const step = (x) => {
      if (x.kind === 'blocked') return h('li', { class: 'outreach-step bad', role: alertOnce(`blocked: ${x.items.join(' | ')}`) }, h('strong', {}, x.text), h('ul', {}, x.items.map((b) => h('li', {}, b))));
      if (x.kind === 'paused') return item('outreach-step warn', x, (said) => [blocked ? null : act(x.campaign, 'resume', 'Resume', said), open(x.campaign, 'Open it')]);
      if (x.kind === 'draft') return item('outreach-step', x, (said) => [keeper.mark(`next:${x.campaign.id}:test`, link(href('templates', x.campaign.template), 'Send a test')),
        blocked ? null : act(x.campaign, 'start', 'Start', said), open(x.campaign, 'Open it')]);
      if (x.kind === 'sending') return h('li', { class: 'outreach-step' }, h('span', {}, x.text), actions(open(x.campaign, 'See progress')));
      if (x.kind === 'import') return h('li', { class: 'outreach-step' }, h('span', {}, x.text), actions(keeper.mark('next:contacts', link(href('contacts', 'import'), 'Import contacts'))));
      return h('li', { class: 'outreach-step' }, h('span', {}, x.text), actions(keeper.mark('next:contacts', link(href('campaigns', 'new'), 'Build a campaign'))));
    };
    return [h('h2', { id: 'outreach-next-title' }, 'Next step'),
      steps.length ? h('ul', { class: 'outreach-steps' }, steps.map(step)) : h('p', { class: 'outreach-step' }, 'Nothing waiting.')];
  };

  /** What the backend warns about, how it sends, and the bounce and complaint rates. */
  let account = null; // the folded "Whole mail account" block: stays open across a redraw if the owner opened it
  const healthBlock = () => {
    const st = s.settings || {};
    const pace = (st.intervalSeconds || 0) < 90 ? `${num(st.intervalSeconds)} seconds` : `${Math.round(st.intervalSeconds / 60)} minutes`;
    const through = st.transport === 'log' ? 'to the log only (nothing leaves the backend)' : st.transport === 'ses' ? 'through Amazon SES' : `through ${st.transport || 'the backend'}`;
    const d = deliverability(app, s, { open: Boolean(account?.open), alertOnce, mark: keeper.mark });
    account = d.account;
    return [
      (st.warnings || []).length ? h('div', { class: 'outreach-box warn' }, h('strong', {}, 'Worth knowing'), h('ul', {}, st.warnings.map((w) => h('li', {}, w)))) : null,
      h('p', { class: 'muted' }, `Sends ${through} as ${st.from || '—'}, replies to ${st.replyTo || '—'}`,
        st.transport === 'ses' ? `, ${st.region || ''}${st.configurationSet ? ` · configuration set ${st.configurationSet}` : ''}` : '',
        `. At most ${num(st.dailyLimit)} a day, about ${pace} apart${st.hours ? `, ${st.hours}` : ''}.`),
      d.els,
    ];
  };

  /** The counts: contacts by status, and the last 30 days. */
  const figures = () => {
    const st = s.settings || {}, by = s.contacts?.byStatus || {}, l30 = s.last30 || {};
    return [
      h('h2', {}, 'Contacts'),
      h('div', { class: 'stats' }, tile('All', num(s.contacts?.total)), STATUSES.map((k) => tile(k, num(by[k])))),
      h('h2', {}, 'Last 30 days'),
      h('div', { class: 'stats' }, tile('Sent', num(l30.sent)), tile('Delivered', num(l30.delivered)),
        tile('Bounced', num(l30.bounced), 'Permanent bounces: the address is now on the do-not-contact list.'),
        tile('Soft bounces', num(l30.softBounces), 'Mailbox full or server busy: tried again.'),
        tile('Complaints', num(l30.complained), `Marked as spam. ${num(st.pauseAfterComplaints || 1)} pauses the campaign.`),
        tile('Unsubscribed', num(l30.unsubscribed)),
        tile('Sent today', `${num(s.sentToday)} / ${num(st.dailyLimit)}`, 'All campaigns together, against the backend’s daily cap.'),
        tile('Do not contact', num(s.suppressions))),
    ];
  };

  // Everything below is drawn from one summary and drawn again together, by an action or by the refresh timer, so no
  // two figures on the tab can be of different ages. The admin announces every change inside its page (it is one
  // polite live region); these regions opt out, or a screen reader would read the tab out every 30 seconds. What does
  // deserve saying is said once: an alert that is new, and a campaign that stopped by itself (a toast).
  const quiet = (attrs = {}) => ({ ...attrs, 'aria-live': 'off' });
  const next = h('section', quiet({ class: 'outreach-next', 'aria-labelledby': 'outreach-next-title' }));
  const health = h('div', quiet());
  const counts = h('div', quiet());
  const list = h('div', quiet());
  const events = h('div', quiet(), notice('Loading…'));
  const paint = (prefer) => keeper.redraw(() => {
    alerting = new Set();
    put(next, nextBlock());
    put(health, healthBlock());
    put(counts, figures());
    put(list, campaignTable(app, s.campaigns || [], keeper), refreshNote(app, s.campaigns || []));
    alerted = alerting;
  }, prefer);
  paint();

  /** What bounced, complained or was delayed. One request at a time; a failed re-read leaves the table as it was. */
  let reading = null, read = false;
  const readEvents = () => (reading ||= app.call('/outreach/events?limit=30').then((d) => {
    read = true;
    put(events, table(['When', 'What', 'Address', cfg.outlet, 'Detail'],
      (d.items || []).map((e) => [when(e.at), [e.type, e.subType].filter(Boolean).join(' · '), e.email, e.outlet || '', cell(clip(e.diagnostic, 160), 'muted')]),
      'Nothing reported yet. Bounces, complaints, rejects and delays appear here.'));
  }).catch((error) => { if (!read) put(events, notice(error.message, 'error')); }).finally(() => { reading = null; }));
  if (!held) readEvents(); // drawn from a held summary, the refresh that follows at once reads them

  return {
    el: h('div', {}, next, health, counts, h('h2', {}, 'Campaigns'), list, h('h2', {}, 'Bounces and complaints'), events),
    fromSummary: true,
    sending: () => (s.campaigns || []).some((c) => c.status === 'sending'),
    idle: () => !keeper.open,
    /** Read the summary again and draw all of it. Without `prefer` nobody pressed anything (the timer, or the tab opened from a held summary): a campaign that stopped meanwhile is said. */
    refresh: async (prefer) => {
      try {
        const before = s.campaigns || [];
        s = (await app.call('/outreach/summary')) || {};
        app.summary = s;
        paint(prefer);
        if (!prefer) sayChanges(app, before, s.campaigns || []);
      } finally { await readEvents(); }
    },
  };
}

/**
 * Bounce and complaint rates. This site's own outreach first, from its own
 * messages. The mail account's figures — everything that sends from it —
 * are folded away below, and only when the summary has them (`ses`,
 * `deliverability.account`): a backend that does not send through Amazon SES
 * leaves them out and the block is not drawn.
 *
 * The two kinds of row spell their counts differently, as the backends do:
 * outreach rows say `bounced` / `complained`, account rows `bounces` / `complaints`.
 *
 * → { els, account }: what to draw, and the folded account block (or null).
 * `open` draws that block open; `alertOnce(key)` gives the role of an alert
 * box; `mark` is the region's focusKeeper.mark, for the block's one control.
 */
function deliverability(app, s, { open = false, alertOnce = () => 'alert', mark = (key, el) => el } = {}) {
  const { h, tile, table, notice } = app;
  const product = app.cfg.product;
  const st = s.settings || {}, ses = s.ses || null, l30 = s.last30 || {}, d = s.deliverability || {};
  const account = Array.isArray(d.account) ? d.account : null;
  const sum = (rows, key) => rows.reduce((n, x) => n + (x[key] || 0), 0);
  const aSent = sum(account || [], 'sent'), aBounces = sum(account || [], 'bounces'), aComplaints = sum(account || [], 'complaints');
  const ob = pct(l30.bounced, l30.sent), oc = pct(l30.complained, l30.sent);
  const ab = account ? pct(aBounces, aSent) : null, ac = account ? pct(aComplaints, aSent) : null;
  const worst = Math.max(ob || 0, ab || 0);
  const amazon = Boolean(ses || account || st.transport === 'ses');
  const status = !ses ? null
    : ses.sendingEnabled === false ? ['Sending paused', 'bad']
    : ses.productionAccess === false ? ['Sandbox: only verified addresses receive mail', 'warn']
    : [ses.enforcementStatus || 'Production', ses.enforcementStatus && ses.enforcementStatus !== 'HEALTHY' ? 'bad' : 'ok'];
  const whose = ab !== null && (ab || 0) > (ob || 0) ? 'the whole mail account' : `${product} outreach`;
  const days = (rows, bounced, complained, empty) => table(['Day (UTC)', '#Sent', '#Bounced', '#Complained', '#Bounce rate'],
    [...rows].sort((a, b) => String(b.date).localeCompare(String(a.date))).map((x) => {
      const p = pct(x[bounced], x.sent), level = bounceLevel(p);
      return [x.date, num(x.sent), num(x[bounced]), num(x[complained]), h('span', { class: level ? `rate-${level}` : null }, shown(p))];
    }), empty);

  const alert = worst < 5 ? '' : `Bounce rate ${shown(worst)} (${whose})`;
  const folded = account || d.accountError || ses ? h('details', { class: 'outreach-account', open: open ? '' : null },
    mark('account', h('summary', {}, `Whole mail account, last 14 days: ${num(aSent)} sent, bounces ${shown(ab)}, complaints ${shown(ac, 2)}`)),
    h('p', { class: 'muted' }, `Amazon rates the account as a whole, so everything that sends from it counts towards the same limits: a review at 5 % bounces or 0.1 % complaints, a possible pause at 10 % or 0.5 %. None of this is ${product}’s sending unless the table above shows it.`),
    h('div', { class: 'stats' },
      tile('Account bounces', shown(ab), `Everything on the account, last 14 days: ${num(aBounces)} of ${num(aSent)}.`, bounceLevel(ab)),
      tile('Account complaints', shown(ac, 2), `Everything on the account, last 14 days: ${num(aComplaints)} of ${num(aSent)}.`, complaintLevel(ac)),
      ses ? tile('Sent in 24 hours', `${num(ses.sentLast24Hours)} / ${num(ses.max24HourSend)}`, 'Everything on the account against its daily quota.') : null),
    d.accountError ? notice(`Amazon’s statistics for the account: ${d.accountError}`, 'error') : null,
    days(account || [], 'bounces', 'complaints', 'Nothing sent in the last 14 days.')) : null;

  return { account: folded, els: [
    h('h2', {}, 'Deliverability', status ? h('span', { class: `badge rate-${status[1]}` }, status[0]) : null),
    status ? h('p', { class: 'muted outreach-hint' }, 'The badge is the Amazon SES account, as Amazon rates it.') : null,
    s.sesError ? notice(`SES account: ${s.sesError}`, 'error') : null,
    alert ? h('div', { class: `outreach-box ${worst >= 10 ? 'bad' : 'warn'}`, role: alertOnce(worst >= 10 ? 'bounces at the limit' : 'bounces under review') }, h('strong', {}, alert),
      worst >= 10 ? ` — at the 10 % limit${amazon ? ': Amazon may pause sending for everything on the account' : ' where mail providers stop accepting a sender'}. Pause the campaigns and clean the list.`
        : ` — in the 5–10 % zone${amazon ? ' where Amazon reviews an account' : ' where mail providers start to distrust a sender'}. Check the addresses before the next wave.`) : null,
    h('div', { class: 'stats' },
      tile('Bounces', shown(ob), `${product} outreach, last 30 days: ${num(l30.bounced)} of ${num(l30.sent)} emails bounced.${st.pauseBounceRate ? ` A campaign pauses itself above ${shown(100 * st.pauseBounceRate, 0)}.` : ''}`, bounceLevel(ob)),
      tile('Complaints', shown(oc, 2), `${product} outreach, last 30 days: ${num(l30.complained)} of ${num(l30.sent)} marked as spam. ${num(st.pauseAfterComplaints || 1)} pauses the campaign.`, complaintLevel(oc))),
    days(d.outreach || [], 'bounced', 'complained', `${product} has sent nothing in the last 14 days.`),
    h('p', { class: 'muted' }, `${product}’s own figures, from its own messages and the bounce and complaint reports that came back; a bounce counts on the day its email went out.`),
    folded,
  ] };
}
