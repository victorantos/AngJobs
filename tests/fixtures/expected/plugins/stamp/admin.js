// fixture admin module — the admin imports this by the URL in api/site.json.
// The screen shows what it was handed, so tests can read the context off the element.
import { label } from './admin-label.js?v=12f3559b';

let opened = 0; // module scope survives a re-mount; the element does not

function stamp(ctx) {
  const { h, options, path, toast, confirm } = ctx;
  return h('p', { class: 'stamp-screen', 'data-context': Object.keys(ctx).sort().join(' '),
    'data-note': options.note, 'data-path': JSON.stringify(path), 'data-opened': ++opened,
    onclick: async () => toast((await confirm('Stamp it?', { danger: true, label: 'Stamp', detail: 'Ink is permanent.' })) ? 'Stamped.' : 'Left blank.', 'success') }, label);
}

export default { screens: { stamp } };
