// plugins/outreach/lib/templates.js — the Templates tab: see an email as a
// contact would get it, send yourself a test, and the list of templates.
// Templates are the backend's files; nothing is edited here.

import { contactRef, languagesOf } from './core.js';

/** rest: [] or [template, language, contact] — `#/outreach/templates/press/de/42` opens that preview. */
export function templates(app, summary, rest) {
  const { h, put, notice, table, cell, field, select } = app;
  const { cfg, state } = app;
  const [wantKey, wantLanguage, wantContact] = rest;
  const out = h('div', {}, notice('Loading…'));

  app.catalog(true).then((d) => {
    const items = d?.items || [];
    const keys = [...new Set(items.map((t) => t.key))];
    const languages = languagesOf(summary, d);
    const template = select(keys, keys.includes(wantKey) ? wantKey : keys[0] || '');
    const language = select(languages, wantLanguage || 'en');
    const contact = h('input', { type: 'text', inputmode: 'numeric', size: '10', placeholder: 'a sample', value: wantContact ? String(wantContact) : '', class: 'outreach-short' });
    const to = h('input', { type: 'email', size: '26', placeholder: cfg.testPlaceholder, autocomplete: 'email', value: app.recall('testTo') });
    const head = h('div', { role: 'status' });
    const frame = h('iframe', { sandbox: '', title: 'Email preview', class: 'outreach-frame' });
    const plain = h('pre', { class: 'outreach-plain', hidden: '' });
    const sent = h('span', { role: 'status', class: 'muted' });
    // A contact's id is a number on most backends. Text is taken only when the list has shown ids that are text, or the address of this page carried one.
    const textIds = state.textIds || Boolean(wantContact && !/^\d+$/.test(wantContact));
    const ask = () => {
      try { return { template: template.value, language: language.value, contactId: contactRef(contact.value, textIds) }; } catch (error) { contact.focus(); throw error; }
    };

    const preview = async () => {
      const p = await app.call(cfg.paths.preview, ask());
      put(head, h('p', {}, h('strong', {}, 'To: '), p.to, h('br', {}), h('strong', {}, 'Subject: '), p.subject, h('br', {}), h('span', { class: 'muted' }, `${p.template} · ${p.language}`)));
      frame.srcdoc = p.html || '';
      put(plain, p.text || '');
    };
    const previewButton = h('button', { type: 'button', class: 'primary', onclick: (e) => app.busy(e.target, preview) }, 'Preview');
    const plainButton = h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => {
      plain.hidden = !plain.hidden;
      plainButton.setAttribute('aria-pressed', String(!plain.hidden));
    } }, 'Plain text');
    const testButton = h('button', { type: 'button', onclick: (e) => app.busy(e.target, async () => {
      const address = to.value.trim();
      if (!address) { to.focus(); throw new Error('Give the address to send the test to.'); }
      app.remember('testTo', address);
      put(sent, 'Sending…');
      try {
        const r = await app.call(cfg.paths.test, { to: address, ...ask() });
        if (!r?.ok) throw new Error(`Not sent: ${r?.error || 'the backend gave no reason.'}`);
        put(sent, `Sent to ${address} (subject marked [Test]).`);
        app.toast(`Sent to ${address} (subject marked [Test]).`, 'success');
      } catch (error) { put(sent, ''); throw error; }
    }) }, 'Send test');

    put(out,
      h('p', { class: 'muted' }, cfg.templatesHint || 'The templates are files in your backend; a change there goes live with its next deploy.'),
      // Said whatever templatesHint is: the frame below inherits the admin page's security policy, and a strict one strips an email's styling.
      h('p', { class: 'muted' }, 'The preview shows the email a contact would get, with their name and links. If it looks unstyled, your site’s security policy is removing the email’s styles here, not from the email. To see it exactly as it arrives, send yourself a test: its subject is marked [Test] and its unsubscribe link does nothing.'),
      h('div', { class: 'outreach-filters' }, field('Template', template), field('Language', language), field('Contact number (empty: a sample contact)', contact),
        previewButton, plainButton),
      h('div', { class: 'outreach-filters' }, field('Send a test to', to), testButton, sent),
      head, frame, plain,
      h('h2', {}, 'All templates'),
      table(['Key', 'For', 'English subject', 'Also in'], keys.map((k) => {
        const en = items.find((t) => t.key === k && t.language === 'en') || {};
        const more = [...new Set(items.filter((t) => t.key === k && t.language !== 'en').map((t) => t.language))];
        return [h('button', { type: 'button', class: 'linklike outreach-key', 'aria-label': `Preview ${k}`, onclick: () => { template.value = k; app.busy(previewButton, preview); } }, k),
          cell(en.audience || '', 'muted'), en.subject || '—', more.join(' ') || '—'];
      }), 'The backend has no templates.'));
    if (keys.includes(wantKey)) app.busy(previewButton, preview);
  }).catch((error) => put(out, notice(error.message, 'error')));

  return { el: out };
}
