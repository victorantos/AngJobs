// plugins/outreach/admin.js — the Outreach screen: the owner's place for the
// emails a site sends to people it wants to reach (press, schools, partners).
// One sidebar link, five tabs:
//
//   Overview        what to do next, deliverability, the campaigns, what bounced
//   Contacts        the list, the import, what can be done to one contact
//   Campaigns       who gets it → draft → start → progress
//   Templates       preview an email, send yourself a test
//   Do not contact  addresses and domains that are never written to
//
// Everything lives in the site's own backend, which must speak the contract in
// README.md (GET /outreach/summary and nineteen more routes). dataScreen signs
// in and loads the summary; every other read and write goes through apiFetch,
// which attaches the same sign-in. This plugin never sees a token. Nothing is
// sent until a campaign is started, and then only by the backend's own sender.
//
// The address remembers the tab and the open record (#/outreach/campaigns/42).
// A link or a tab inside the screen is followed in place: the address moves
// (history.pushState) and only the tab's panel is drawn again, from the summary
// already held. A pasted address, a reload, Back and Forward go through the
// admin, which opens the screen again; what must outlive that is kept in
// `state` below. The files in lib/ hold one tab each.

import { TABS, settings, route, href, errorMessage, autoRefresh, inTurn } from './lib/core.js';
import { kit } from './lib/ui.js';
import { overview } from './lib/overview.js';
import { contacts } from './lib/contacts.js';
import { campaigns } from './lib/campaigns.js';
import { templates } from './lib/templates.js';
import { suppressions } from './lib/suppressions.js';

const VIEWS = { overview, contacts, campaigns, templates, 'do-not-contact': suppressions };

// What outlives a re-open of the screen (this module is imported once per page load).
const state = {
  filter: {},          // the Contacts tab's filter
  offset: 0,           // …and its page
  selected: null,      // contact ids ticked for "New campaign from selected"
  previewSeen: false,  // a contact carried a `preview` field: the backend has per-contact site links
  textIds: false,      // a contact's id was text, not a number: the "Contact number" box takes any text
  catalog: null,       // GET /outreach/templates, asked once (a Promise)
};

const storage = {
  get(key) { try { return localStorage.getItem(key) || ''; } catch { return ''; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } },
};

export default {
  screens: {
    outreach: (ctx) => {
      const cfg = settings(ctx.options, ctx.siteInfo, globalThis.location?.host);
      const recall = (key) => storage.get(`${cfg.prefix}.outreach.${key}`);
      const remember = (key, value) => storage.set(`${cfg.prefix}.outreach.${key}`, value);
      // The address decides the tab; the one remembered is only for "#/outreach" with nothing after it.
      let at = route(ctx.path, recall('tab'));

      /** GET (no body) or POST JSON. Resolves the parsed answer (null for a 204); rejects with the backend's own words and the status. */
      async function call(path, body) {
        const init = body === undefined ? { service: cfg.service }
          : { service: cfg.service, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
        const response = await ctx.apiFetch(path, init);
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
        if (!response.ok) throw Object.assign(new Error(errorMessage(data, response.status)), { status: response.status });
        return data;
      }

      /** Go to another place in this screen (set once the screen is drawn). */
      let go = (hash) => { globalThis.location.hash = hash; };
      // A plain click on a link to this screen is followed in place; with a modifier key or another button it is the browser's (a new window).
      const ui = kit(ctx.h, (event, hash) => {
        if (!hash.startsWith('#/outreach') || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        go(hash, event.target);
      });
      const { h, put } = ui;
      // What went wrong with the last action that has no line of its own, kept on the page: a toast is gone in eight seconds.
      const problem = h('p', { class: 'outreach-error outreach-problem', role: 'alert' });
      let loop = null;
      const app = {
        ...ui, cfg, state, call, recall, remember,
        summary: null,
        /** Campaign id → what the backend said when it refused the last action on it. Shown with the campaign until the next action on it. */
        refused: new Map(),
        /** Buttons at work right now. The refresh timer waits for them: it must not draw a fresh, enabled button over the one that is busy. */
        acting: 0,
        toast: ctx.toast, confirm: ctx.confirm,
        go: (hash) => go(hash),
        /** The backend's templates, asked once per page load; `fresh` asks again (the Templates tab). A failure is not kept. */
        catalog(fresh = false) {
          if (fresh || !state.catalog) {
            const asked = call('/outreach/templates');
            state.catalog = asked;
            asked.catch(() => { if (state.catalog === asked) state.catalog = null; });
          }
          return state.catalog;
        },
        /**
         * Run a button's work with the button disabled. A failure is said in a toast and stays on the page: through
         * `say` when the button has a line of its own nearby (say(text); '' takes it away), else in the line above the tabs.
         * A disabled button loses the keyboard focus and a dialog cannot give it back, so when the work ends with the
         * focus nowhere (the owner answered Cancel, the backend refused) the button gets it again.
         */
        async busy(button, work, say = (text) => put(problem, text)) {
          button.disabled = true;
          app.acting++;
          put(problem);
          say('');
          try { return await work(); } catch (error) { say(error.message); ctx.toast(error.message, 'error'); } finally {
            app.acting--;
            button.disabled = false;
            // "Nowhere" is <body>, or a button of the dialog that has just closed and is about to be taken out of the page.
            const active = globalThis.document?.activeElement;
            const nowhere = !active || active === globalThis.document?.body || Boolean(active.closest?.('dialog:not([open])'));
            if (button.isConnected !== false && nowhere) button.focus({ preventScroll: true });
          }
        },
        /** After an action changed a campaign: fetch the figures again, draw them, and keep refreshing if something now sends. */
        changed: async () => {},
        /** A view that learns late that a campaign is sending (one campaign, fetched after the screen is drawn) starts the refreshing with this. */
        watch: () => {},
      };

      return ctx.dataScreen({
        title: 'Outreach',
        path: '/outreach/summary',
        service: cfg.service,
        hint: 'Your backend decides who may see this: a GitHub sign-in with push access to the site’s repository, or the backend’s own admin token.',
        // Called with the summary on the first load and on every Refresh.
        render: (summary) => {
          app.summary = summary || {};
          app.refused.clear();
          const tabs = ui.tablist(TABS, (id) => href(id));
          const panel = h('div', { id: 'outreach-panel', role: 'tabpanel', tabindex: '-1' });
          const root = h('div', { class: 'outreach' }, tabs.el, problem, panel);
          let shown = null;

          /** Draw the tab `at` names into the panel. `fresh`: the summary was fetched just now; otherwise the tab is drawn from the one held and reads its figures again by itself. */
          const open = (fresh) => {
            loop?.stop();
            remember('tab', at.tab);
            put(problem);
            tabs.select(at.tab);
            panel.setAttribute('aria-labelledby', `outreach-tab-${at.tab}`);
            const view = shown = VIEWS[at.tab](app, app.summary, at.rest, !fresh);
            put(panel, view.el);
            app.changed = async () => {};
            app.watch = () => {};
            if (!view.refresh) return;
            // While a campaign is sending, its figures refresh by themselves. One refresh at a time, the timer's and an
            // action's alike. The loop belongs to this drawing of this tab and ends itself once that is gone.
            const refresh = inTurn(view.refresh);
            const mine = loop = autoRefresh({ sending: view.sending, alive: () => shown === view && root.isConnected !== false, tick: () => (view.idle() && !refresh.busy && !app.acting ? refresh() : null) });
            app.changed = async (prefer) => { await refresh(prefer); mine.start(); };
            app.watch = mine.start;
            if (!fresh && view.fromSummary) app.changed().catch((error) => put(problem, error.message));
          };

          go = (hash, from) => {
            if (!globalThis.history?.pushState) { globalThis.location.hash = hash; return; } // the admin opens the screen again
            if (globalThis.location.hash !== hash) globalThis.history.pushState(null, '', hash);
            at = route(hash.split('/').slice(2).filter(Boolean).map(decodeURIComponent), '');
            open(false);
            // A tab that was pressed is still there and keeps the focus. Anything else pressed is gone with the old
            // panel: the new one takes the focus and the page returns to its top, as when the admin opens a screen.
            if (tabs.els.includes(from)) return;
            globalThis.scrollTo?.(0, 0);
            panel.focus({ preventScroll: true });
          };

          open(true);
          return root;
        },
      });
    },
  },
};
