// plugins/outreach/lib/contacts.js — the Contacts tab: the filter, the import,
// and the list with what can be done to one contact or to the ticked ones.

import { STATUSES, PRIORITIES, PAGE, num, when, clip, href, chunks, groupKeys, hasFeature, languagesOf, templateKeys, contactChanges, parseImport } from './core.js';
import { focusKeeper } from './ui.js';

/** The filter fields, in the order they go into the query string. */
const FILTERS = ['status', 'template', 'segment', 'priority', 'language', 'tag', 'q'];

/** rest: [], [status] — `#/outreach/contacts/hold` opens the list on one status — or ['import']: the list with the import form open. */
export function contacts(app, summary, rest) {
  const { h, put, notice, table, drawer, actions, link, field, select, fill, smallForm } = app;
  const { cfg, state } = app;
  const keeper = focusKeeper();
  if (STATUSES.includes(rest[0])) { state.filter = { ...state.filter, status: rest[0] }; state.offset = 0; }
  const filter = state.filter;

  // --- the filter ---
  const controls = {
    status: select(STATUSES, filter.status || '', 'any'),
    template: select(groupKeys(summary.contacts?.byTemplate), filter.template || '', 'any'),
    segment: select(groupKeys(summary.contacts?.bySegment), filter.segment || '', 'any'),
    priority: select(PRIORITIES, filter.priority || '', 'any'),
    language: select(languagesOf(summary, null), filter.language || '', 'any'),
    tag: h('input', { type: 'text', size: '10', value: filter.tag || '' }),
    q: h('input', { type: 'search', size: '16', value: filter.q || '' }),
  };
  // The languages are the backend's: the summary's own, or what its templates say.
  app.catalog().then((catalog) => fill(controls.language, languagesOf(summary, catalog), controls.language.value, 'any')).catch(() => { /* English stays */ });
  const form = h('form', { class: 'outreach-filters', role: 'search', 'aria-label': 'Filter the contacts',
    onsubmit: (e) => {
      e.preventDefault();
      for (const key of FILTERS) state.filter[key] = String(controls[key].value || '').trim();
      state.offset = 0;
      load();
    } },
  field('Status', controls.status), field('Template', controls.template), field('Segment', controls.segment), field('Priority', controls.priority),
  field('Language', controls.language), field('Tag', controls.tag), field('Search', controls.q), h('button', { class: 'primary', type: 'submit' }, 'Show'));

  // --- the list ---
  const status = h('p', { class: 'outreach-count', role: 'status', tabindex: '-1' }, 'Loading…');
  const result = h('div', {});
  const query = () => {
    const p = new URLSearchParams();
    for (const key of FILTERS) if (state.filter[key]) p.set(key, state.filter[key]);
    p.set('limit', String(PAGE));
    p.set('offset', String(state.offset));
    return p.toString();
  };

  /** One contact's row: what it is, and only the buttons its status allows. */
  const row = (c, showPreview, boxes) => {
    const d = drawer(keeper);
    const key = (what) => `contact:${c.id}:${what}`;
    const path = `/outreach/contacts/${encodeURIComponent(c.id)}`;
    const button = (what, label, onclick, cls) => keeper.mark(key(what), h('button', { type: 'button', class: cls || null, 'aria-label': `${label} ${c.email}`, onclick }, label));
    /** Run a button of this row; what the backend refuses is said in the line under the row. */
    const busy = (e, work) => app.busy(e.target, work, d.say);
    /** POST the edit, say so, and draw the list again with the focus on what replaced the button. */
    const save = async (body, said, ...focus) => { await app.call(path, body); app.toast(said, 'success'); await load(focus.map(key)); };
    const quick = (what, label, body, said, ...focus) => button(what, label, (e) => busy(e, () => save(body, said, ...focus)));
    /** A one-field form in the fold-out line under the row (where a prompt() used to be). */
    const ask = (what, label, title, input, body, said, ...focus) => {
      const opener = button(what, label, () => {
        d.open(smallForm({ title, controls: field(title, input), close: () => { d.close(); opener.focus(); }, run: () => save(body(), said, ...focus) }));
        input.focus();
      });
      return opener;
    };
    const reason = h('input', { type: 'text', value: 'held by you', maxlength: '200' });
    const site = h('input', { type: 'url', value: c.preview || '', placeholder: 'https://…', maxlength: '500' });
    const box = h('input', { type: 'checkbox', 'aria-label': `Select ${c.email}` });
    boxes.push([c.id, box]);
    const editButton = button('edit', 'Edit', (e) => busy(e, async () => {
      const catalog = await app.catalog().catch(() => null);
      const first = h('input', { type: 'text', value: c.firstName || '', maxlength: '60' });
      d.open(editForm(c, catalog, first, () => { d.close(); editButton.focus(); }));
      first.focus();
    }));

    /** Template, language, first name, note and tags: the fields the backend lets the owner correct. */
    const editForm = (contact, catalog, first, close) => {
      const template = select(templateKeys(summary, catalog), contact.template || '', 'none');
      const language = select(languagesOf(summary, catalog), contact.language || '');
      const tags = h('input', { type: 'text', value: (contact.tags || []).join(', ') });
      const note = h('textarea', { rows: '3', maxlength: '1000' });
      note.value = contact.note || '';
      return smallForm({ title: `Edit ${contact.email}`, close,
        controls: h('div', { class: 'outreach-edit' }, field('First name (as the email greets them)', first), field('Template', template), field('Language', language),
          field('Tags (commas between)', tags), field('Note', note, 'wide')),
        run: async () => {
          const body = contactChanges(contact, { firstName: first.value, template: template.value, language: language.value, tags: tags.value, note: note.value });
          if (!Object.keys(body).length) { close(); return app.toast('Nothing was changed.'); }
          await save(body, `Saved ${contact.email}.`, 'edit');
        } });
    };

    return { drawer: d, cells: [
      h('label', { class: 'outreach-pick' }, box), // the label is the tap target; the box names itself (aria-label)
      c.priority || '',
      [h('strong', {}, c.outlet || c.name || ''), h('div', { class: 'muted' }, [c.firstName ? `“${c.firstName}”` : '', c.name !== c.outlet ? c.name : ''].filter(Boolean).join(' · '))],
      [c.email, c.note ? h('div', { class: 'muted outreach-note' }, clip(c.note, 110)) : null,
        showPreview && c.preview ? h('div', { class: 'muted' }, link(c.preview, 'preview site', { target: '_blank', rel: 'noopener noreferrer' })) : null],
      [`${c.template || '—'} · ${c.language || '—'}`, (c.tags || []).map((t) => h('div', { class: 'muted' }, t))],
      [c.status, c.holdReason ? h('div', { class: 'muted' }, c.holdReason) : null, c.lastContactedAt ? h('div', { class: 'muted' }, `last email ${when(c.lastContactedAt)}`) : null],
      actions(
        c.template ? keeper.mark(key('preview'), link(href('templates', c.template, c.language, c.id), 'Preview', { class: 'button', 'aria-label': `Preview the email to ${c.email}` })) : null,
        editButton,
        showPreview ? ask('site', c.preview ? 'Site link' : 'Add site link', `Preview website for ${c.email} (https://…; empty removes it)`, site, () => ({ preview: site.value.trim() }), `Saved the site link of ${c.email}.`, 'site') : null,
        c.status === 'new' ? ask('hold', 'Hold', `Why hold ${c.email}?`, reason, () => ({ status: 'hold', holdReason: reason.value.trim() || 'held by you' }), `${c.email} is on hold.`, 'release', 'edit') : null,
        c.status === 'hold' ? quick('release', 'Release', { status: 'new' }, `${c.email} is “new” again.`, 'hold', 'edit') : null,
        ['contacted', 'new'].includes(c.status) ? quick('replied', 'Replied', { status: 'replied' }, `${c.email} is marked as replied.`, 'edit') : null,
        !['unsubscribed', 'bounced', 'complained'].includes(c.status) ? button('stop', 'Stop', (e) => busy(e, async () => {
          if (await app.confirm(`Never write to ${c.email} again?`, { danger: true, label: 'Stop', detail: 'The address goes on the do-not-contact list and stays there.' })) await save({ status: 'unsubscribed' }, `${c.email} will not be written to again.`, 'edit');
        })) : null),
    ] };
  };

  /** Fetch the page the filter asks for and draw it; `prefer` names the control to focus (else the one that had the focus keeps it). */
  async function load(prefer) {
    put(status, 'Loading…');
    try {
      const d = await app.call(`/outreach/contacts?${query()}`);
      const items = d.items || [], total = d.total || 0;
      // The per-contact site link: on when the option says so, when the backend says so, or when a contact carries the field.
      state.previewSeen = state.previewSeen || items.some((c) => c && 'preview' in c);
      state.textIds = state.textIds || items.some((c) => typeof c?.id === 'string' && !/^\d+$/.test(c.id));
      const showPreview = hasFeature('preview', cfg.features, summary, state.previewSeen);
      const boxes = [];
      const pick = () => boxes.filter(([, box]) => box.checked).map(([id]) => id);
      const page = (step) => () => { state.offset = Math.max(0, state.offset + step); load(['count']); };
      const showing = total > PAGE ? `showing ${num(state.offset + 1)}–${num(Math.min(state.offset + PAGE, total))}` : '';
      /** Previous and Next. Above the list and, when there is more than one page, under it too: 200 stacked contacts are a long way to scroll back up. */
      const pager = () => [
        state.offset > 0 ? h('button', { type: 'button', onclick: page(-PAGE) }, 'Previous') : null,
        state.offset + PAGE < total ? h('button', { type: 'button', onclick: page(PAGE) }, 'Next') : null];
      keeper.redraw(() => {
        keeper.mark('count', status);
        const rows = items.map((c) => row(c, showPreview, boxes)); // inside the redraw: a row marks its buttons for the focus
        put(status, `${num(total)} ${total === 1 ? 'contact' : 'contacts'}${showing ? ` · ${showing}` : ''}`);
        put(result,
          h('p', { class: 'update-actions' },
            items.length ? h('label', { class: 'outreach-check' }, h('input', { type: 'checkbox', onchange: (e) => boxes.forEach(([, box]) => { box.checked = e.target.checked; }) }), 'Select all on this page') : null,
            pager(),
            h('button', { type: 'button', onclick: () => {
              const ids = pick();
              if (!ids.length) return app.toast('Tick the contacts first.');
              state.selected = ids;
              app.go(href('campaigns', 'selected'));
            } }, 'New campaign from selected'),
            h('button', { type: 'button', class: 'danger', onclick: (e) => app.busy(e.target, async () => {
              const ids = pick();
              if (!ids.length) return app.toast('Tick the contacts first.');
              if (!(await app.confirm(`Erase ${num(ids.length)} ${ids.length === 1 ? 'contact' : 'contacts'}?`, { danger: true, label: 'Erase',
                detail: 'Their messages are erased with them. The addresses go on the do-not-contact list, so they are never added again.' }))) return;
              await app.call('/outreach/contacts/delete', { ids, suppress: true });
              app.toast(`${num(ids.length)} erased.`, 'success');
              await load(['count']);
            }) }, 'Erase selected')),
          table(['~Select', 'Priority', cfg.outlet, 'Address', 'Template · tags', 'Status', '~Actions'], rows, 'No contact matches.', 'wide'),
          showing ? h('p', { class: 'update-actions' }, h('span', { class: 'muted' }, `${showing[0].toUpperCase()}${showing.slice(1)} of ${num(total)}`), pager()) : null);
      }, prefer);
    } catch (error) {
      put(status, '');
      put(result, notice(error.message, 'error'));
    }
  }

  load();
  return { el: h('div', {}, form, importer(app, summary, load, rest[0] === 'import'), status, result) };
}

/**
 * Import from CSV (a header row; the columns are found by name) or JSON, a
 * batch at a time. A CSV column nothing reads is asked about before anything
 * is written: contacts imported without their outlet cannot be put right by
 * importing again in "fill" mode alone, and the owner should choose.
 */
function importer(app, summary, reload, open = false) {
  const { h, put, notice, field } = app;
  const { cfg, state } = app;
  const text = h('textarea', { rows: '6', class: 'outreach-paste', placeholder: `Email, Name, First name, ${cfg.outlet}, Segment, Priority, Country, Language, Template, Tags, Note…` });
  const file = h('input', { type: 'file', accept: '.csv,.tsv,.json,text/csv,application/json', onchange: async () => { if (file.files?.[0]) text.value = await file.files[0].text(); } });
  const mode = h('select', {}, h('option', { value: 'fill', selected: '' }, 'fill their empty fields only'), h('option', { value: 'replace' }, 'overwrite them with the import'));
  const status = h('div', { role: 'status' });
  return h('details', { class: 'outreach-import', open: open ? '' : null }, h('summary', {}, 'Import contacts'),
    h('p', { class: 'muted' }, 'A spreadsheet saved as CSV (or copied and pasted) with a header row, or JSON: {"contacts":[…]}. Your backend decides what it takes: an address on the do-not-contact list is skipped, and one it doubts (no mail server for the domain, a noreply@ address) is put on hold with the reason. New contacts start as “new”. Nothing is sent by an import: only by a campaign you start.'),
    field('A CSV or JSON file', file), field('…or paste it here', text), field('Contacts already known', mode),
    h('button', { class: 'primary', type: 'button', onclick: (e) => app.busy(e.target, async () => {
      const { contacts: found, ignored } = parseImport(text.value, { columns: cfg.csvColumns, outlet: cfg.outletLower, preview: hasFeature('preview', cfg.features, summary, state.previewSeen) });
      if (!found.length) throw new Error('No contacts found in that text.');
      if (ignored.length && !(await app.confirm(`Import without ${ignored.length === 1 ? 'the column' : 'the columns'} ${ignored.map((x) => `“${x}”`).join(', ')}?`, { label: 'Import anyway',
        detail: `Nothing here reads ${ignored.length === 1 ? 'that header' : 'those headers'}, so ${num(found.length)} ${found.length === 1 ? 'contact' : 'contacts'} would be written without ${ignored.length === 1 ? 'it' : 'them'}. Rename the header to one this screen knows, or have the site add it to the plugin’s csvColumns option.` }))) {
        return put(status, notice(`Nothing was imported. Not read: ${ignored.join(', ')}.`));
      }
      let created = 0, updated = 0, done = 0;
      const skipped = [], held = [];
      for (const batch of chunks(found, cfg.importBatch)) {
        put(status, notice(`Importing ${num(done + 1)}–${num(done + batch.length)} of ${num(found.length)}…`));
        const d = await app.call('/outreach/contacts', { mode: mode.value, contacts: batch });
        created += d.created || 0; updated += d.updated || 0; skipped.push(...(d.skipped || [])); held.push(...(d.held || []));
        done += batch.length;
      }
      const notes = [...held, ...skipped];
      put(status, notice(`${num(created)} added, ${num(updated)} updated, ${num(held.length)} put on hold, ${num(skipped.length)} skipped.`),
        ignored.length ? h('p', { class: 'muted' }, `Columns left out because nothing here reads them: ${ignored.join(', ')}.`) : null,
        notes.length ? h('ul', { class: 'muted' }, notes.slice(0, 80).map((x) => h('li', {}, `${x.email}: ${x.reason}`))) : null,
        notes.length > 80 ? h('p', { class: 'muted' }, `…and ${num(notes.length - 80)} more.`) : null);
      reload();
    }, (text) => put(status, text ? notice(text, 'error') : null)) }, 'Import'), status);
}
