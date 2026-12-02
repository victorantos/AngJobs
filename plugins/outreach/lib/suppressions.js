// plugins/outreach/lib/suppressions.js — the "Do not contact" tab: the list of
// addresses and whole domains that are never written to, with a search box.

import { num, when, clip, chunks } from './core.js';
import { focusKeeper } from './ui.js';

/** As many rows as one request asks for; the search finds what lies beyond them. */
const LIMIT = 1000;
/** Addresses per POST when adding: small enough for a backend with a tight request-body limit. */
const ADD_BATCH = 200;

export function suppressions(app) {
  const { h, put, notice, table, cell, field } = app;
  const keeper = focusKeeper();
  let q = '';
  const box = h('textarea', { rows: '3', class: 'outreach-paste' });
  const search = h('input', { type: 'search', size: '24', placeholder: 'part of an address or domain' });
  const count = h('p', { class: 'muted outreach-count', role: 'status', tabindex: '-1' }, 'Loading…');
  const result = h('div', {});

  async function load(prefer) {
    try {
      const d = await app.call(`/outreach/suppressions?limit=${LIMIT}${q ? `&q=${encodeURIComponent(q)}` : ''}`);
      const items = d.items || [], total = d.total ?? items.length;
      keeper.redraw(() => {
        keeper.mark('count', count);
        // `total` is the size of the whole list, with or without a search.
        put(count, q ? `${num(items.length)} of ${num(total)} entries have “${q}” in the address.`
          : `${num(total)} ${total === 1 ? 'entry' : 'entries'}. A bare domain stops everyone there.${total > items.length ? ` Showing the newest ${num(items.length)}: search to find an older one.` : ''}`);
        put(result, table(['Address or domain', 'Why', 'Detail', 'Since', '~Actions'], items.map((x) => [x.email, x.reason, cell(clip(x.detail, 120), 'muted'), when(x.createdAt),
          // Only what a person put there can be taken off again; a bounce, a complaint or an unsubscribe stays.
          x.reason === 'manual' || x.reason === 'invalid' ? h('button', { type: 'button', 'aria-label': `Remove ${x.email}`, onclick: (e) => app.busy(e.target, async () => {
            if (!(await app.confirm(`Allow emails to ${x.email} again?`, { label: 'Remove', detail: 'It comes off the do-not-contact list.' }))) return;
            await app.call('/outreach/suppressions/delete', { emails: [x.email] });
            app.toast(`${x.email} is off the list.`, 'success');
            await load(['count']);
          }) }, 'Remove') : null]), q ? 'Nothing on the list matches.' : 'The list is empty.'));
      }, prefer);
    } catch (error) {
      put(count, '');
      put(result, notice(error.message, 'error'));
    }
  }

  load();
  return { el: h('div', {},
    h('p', { class: 'muted' }, 'Bounced, complaining and unsubscribed addresses land here by themselves and stay, so they are never written to again. Add an address or a whole domain by hand when someone asks you to stop.'),
    field('Addresses or whole domains, one per line', box),
    h('p', {}, h('button', { type: 'button', class: 'primary', onclick: (e) => app.busy(e.target, async () => {
      const emails = box.value.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
      if (!emails.length) { box.focus(); throw new Error('Type at least one address or domain.'); }
      let added = 0;
      for (const batch of chunks(emails, ADD_BATCH)) added += (await app.call('/outreach/suppressions', { emails: batch, reason: 'manual', detail: 'Added by you' }))?.added || 0;
      box.value = '';
      app.toast(`${num(added)} added to the list.`, 'success');
      await load(['count']);
    }) }, 'Add to the list')),
    h('form', { class: 'outreach-filters', role: 'search', 'aria-label': 'Search the do-not-contact list', onsubmit: (e) => { e.preventDefault(); q = search.value.trim(); load(['count']); } },
      field('Search the list', search), h('button', { type: 'submit' }, 'Search')),
    count, result) };
}
