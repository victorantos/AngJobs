# outreach

One screen in the admin, "Outreach", for writing to people who never asked to hear from you and doing it properly: a list of contacts, campaigns that send a few emails a day, a preview and a test of every email, the bounces and complaints that come back, and a do-not-contact list.

The plugin is only the screen. It keeps nothing and sends nothing: your own backend does both, and the screen talks to it over the HTTP contract written out below. `plain-cms/backend` does not have these routes. Two backends that do are the Tuneping API and the Tapelark backend (both ASP.NET, both sending through Amazon SES); the screen's tests run against fixtures written from the code of both.

Nothing of the plugin reaches a visitor's page. It has no build hook and no client script: the build publishes `admin.js`, `admin.css` and `lib/*.js` under `/plugins/outreach/` and the admin loads them when the owner opens the screen.

## Turn it on

```json
{
  "plugins": ["outreach"],
  "services": { "backend": "https://api.example.com" },
  "pluginOptions": { "outreach": { "outletLabel": "School" } }
}
```

It is never on by default. Without `services.backend` the screen says that no backend is set; with a backend that lacks the routes it shows the backend's 404.

## The screen

Five tabs, each with an address of its own, so a link can be kept or sent:

| Tab | Address | What is there |
|---|---|---|
| Overview | `#/outreach/overview` | "Next step", warnings, bounce and complaint rates, counts, every campaign, what bounced |
| Contacts | `#/outreach/contacts` (`/contacts/hold` opens one status, `/contacts/import` the import form) | filter, search, import (CSV or JSON), edit, hold, release, stop, erase, "New campaign from selected" |
| Campaigns | `#/outreach/campaigns`, `/campaigns/new`, `/campaigns/<id>` | the list, the form for a new one ("Check who gets it", "Create draft"), one campaign with every message |
| Templates | `#/outreach/templates`, `/templates/<key>/<language>/<contact id>` | preview an email as one contact gets it, send yourself a test |
| Do not contact | `#/outreach/do-not-contact` | search, add addresses or whole domains, remove what a person added |

`#/outreach` alone opens the tab used last.

A tab or a link inside the screen is followed in place: the address changes and only the tab's own content is drawn again, from the summary already loaded (the Overview and the Campaigns list then read their figures again by themselves). A pasted address, a reload, Back and Forward open the screen afresh, as for any admin screen.

"Next step" is worked out from the summary alone, in this order:

1. what stops all sending (the backend's `blockers`);
2. each paused campaign with its reason and a Resume button;
3. each draft ("120 emails queued: send yourself a test, then Start");
4. each sending campaign with today's progress;
5. the contacts: "No contacts yet. Import a list to begin." on an empty backend, else the new contacts that are in no campaign yet;
6. otherwise "Nothing waiting."

The summary says how many contacts are new and how many emails each open campaign still has queued, not whose emails those are. So step 5 is exact only while no campaign is open. With open campaigns it says "About N" (new less queued), and when the queue is at least as long as the list of new contacts it says only "N contacts are new; some or all of them may already be queued in an open campaign." "Check who gets it" on a new campaign gives the exact count.

A campaign's row has only the buttons its status allows: a draft can Start, a sending one can Pause, a paused one can Resume, any of the three can be cancelled ("Cancel campaign") and have its daily limit changed. When the backend refuses one of these (a `409` on Start), its reason is shown under that campaign's row and stays there until the action is tried again.

While a campaign is sending, the tab refreshes about every 30 seconds:

- **What is read again:** on the Overview, the whole summary and then the bounce list, so every figure on the tab is of the same age: "Next step", the warnings, deliverability with its alert, the counts, the campaigns. On the Campaigns tab, the list. On a campaign's own page, that campaign.
- **When:** only while the browser tab is in front and the screen is open, and not while a small form is open in the list.
- **One at a time:** a refresh after an action waits for the timer's refresh if one is out, so two never overlap and an older answer never lands on top of a newer one.
- **Without disturbing the reader:** the page is not scrolled and the keyboard focus stays where it was. A screen reader is not read the tab every 30 seconds; it hears a new alert once, and a toast when a campaign pauses itself or finishes.

## Options

All of them are optional. They are published in `api/site.json` for the admin to read, so **never put a secret in them**.

| Option | Default | What it does |
|---|---|---|
| `service` | `"backend"` | Which entry of `services` in `site.config.json` holds the backend's address. |
| `storagePrefix` | the page's host | Prefix of the two things the browser remembers: the tab used last (`<prefix>.outreach.tab`) and the address the last test went to (`<prefix>.outreach.testTo`). Set it to keep what a site-local copy remembered. |
| `outletLabel` | `"Outlet"` | Your word for where a contact works: "School", "Station", "Company". It names the column, the CSV header and "Only one person per …". |
| `defaultTags` | `""` | Tags the New campaign form starts with (a string with commas, or a list). Empty means any tag. |
| `defaultExcludeTags` | `""` | Tags the form starts with under "…and none of these". |
| `defaultDailyLimit` | `40` | The daily limit the form starts with (1 to 5,000). |
| `testPlaceholder` | `you@<the site's domain>` | The example shown in the empty "Send a test to" box. |
| `templatesHint` | `""` | A sentence above the Templates tab saying where your templates live. Empty prints a general one. |
| `csvColumns` | `{}` | More CSV header names per contact field: `{ "outlet": ["show", "publication"], "segment": "county" }`. Lower case. See "Import" below. |
| `features` | `{}` | Optional parts, forced on or off: `{ "preview": true }`. Unset, the backend and the data decide (see "Optional additions"). |
| `importBatch` | `1000` | How many contacts one import request carries (1 to 5,000). Lower it for a backend that accepts fewer. |
| `paths` | `{}` | Other paths for the two template routes: `{ "preview": "/outreach/templates/preview", "test": "/outreach/templates/test" }`. Defaults `/outreach/preview` and `/outreach/test`. |

The product name in the texts ("Tuneping outreach, last 30 days…") is `site.title`.

### Import

A CSV needs a header row; columns are found by name, in any order. When a column is one nothing reads, the screen asks before it writes anything ("Import without the column “show”?"), because contacts written without their outlet are grouped by address instead. Add the header to `csvColumns` to have it read. Commas, semicolons and tabs all work, so cells copied out of a spreadsheet can be pasted. Header names, lower case:

| Field | Headers |
|---|---|
| `email` (required) | email, e-mail, email address, address |
| `name`, `firstName` | name · first name, firstname |
| `outlet` | outlet, organisation, organization, company, business, and your `outletLabel` |
| `segment`, `template`, `priority`, `country`, `genre` | the same word |
| `language` | language, lang |
| `website` | website, site |
| `source`, `sourceUrl` | source, email source · source url, sourceurl |
| `note` | note, notes |
| `tags` | tags (separated by `,` `;` or `\|` inside the cell) |
| `status`, `holdReason` | status · hold reason, holdreason |
| `lastEpisode` | last episode, lastepisode (a date, `yyyy-mm-dd`) |
| `preview` (only with the preview feature) | preview, preview url, preview site |

JSON — a list, or `{ "contacts": [...] }` — is sent as it is.

## Who may use it

The plugin never sees a credential. The admin adds `Authorization: Bearer <token>` to every request: the owner's GitHub sign-in, or the backend's own admin token when the owner pasted one under **Change token**. On a site that sets `site.backendSession`, the person's session with the site itself comes before the GitHub sign-in (`cms-spec.md` §8.8), so a backend with accounts and roles of its own can go by those. Your backend decides what each is worth. The two reference backends accept:

- a GitHub token with push access to the site's repository (they ask GitHub `GET /repos/<owner>/<repo>` with it and cache the answer for a minute), or
- a static admin token from the backend's configuration.

Answer `401` to a credential you do not accept, with or without a body: the admin then shows its token form (or goes back to sign-in when the GitHub sign-in has expired, or when the credential was a site session) and the screen is not drawn. To someone you recognise but do not allow, answer `403` with the reason (`{ "error": "Only the site owner can see this." }`): the admin shows those words instead of asking for a token. A `403` without a reason gets the token form like a `401`. Everything under `/outreach/` is owner-only; the screen makes no public request.

The backend must allow the site's origin in CORS, with the methods `GET` and `POST` and the headers `Authorization` and `Content-Type`.

### With a Content-Security-Policy on `/admin/`

- `connect-src` must list the backend.
- The screen itself needs nothing looser than `style-src 'self'`: it has no `style` attribute and no `<style>` element.
- **The email preview is the exception.** It is an `<iframe sandbox srcdoc>`, and such a frame inherits the admin page's policy (so would a `blob:` or `data:` frame; the plugin cannot lift it). An HTML email is styled almost only with `style` attributes, so under `style-src 'self'` the preview shows the email's text and links with every inline style removed: no colours, no button, default fonts. The Templates tab says so above the preview. The test email is the real thing either way.
- To have the preview look like the email, the admin's policy must add `style-src-attr 'unsafe-inline'`, and `style-src-elem 'self' 'unsafe-inline'` if your emails carry a `<style>` block. Both loosen the policy for the whole admin page, not only for the frame; that is the site's decision to make. Pictures need an `img-src` that covers where the email's images live; a policy with `default-src 'none'` and no `img-src` shows none.

## The backend contract

The base address is `services.<service>`; every path below is added to it. All reads are `GET` without a body. All writes are `POST` with `Content-Type: application/json` and a JSON body — there is no PUT, PATCH or DELETE. JSON is camelCase. Timestamps are UTC in ISO 8601 with a `Z`: `2026-11-27T09:15:10Z`, with or without fraction digits after the seconds (`2026-11-27T09:15:10.0000000Z`); the screen reads both. Days (`deliverability` rows) are `yyyy-MM-dd`.

An answer's body is read as text and parsed as JSON when there is any, so `204 No Content` is a fine answer to a write. On any other status than 2xx the screen shows the first of `error`, `detail`, `title`, `message` in the body that is text, or "The backend answered 409 without saying why." Ids (`contact.id`, `campaign.id`) are sent back exactly as they were given: numbers stay numbers, strings stay strings. The one id a person types is the "Contact number" on the Templates tab: digits are sent as a number, and anything else is refused on the screen unless the contact list has shown ids that are text.

### Routes the screen calls

| # | Request | Body | Answer the screen reads |
|---|---|---|---|
| 1 | `GET /outreach/summary` | | the summary, below |
| 2 | `GET /outreach/events?limit=30` | | `{ items: [{ type, subType, email, diagnostic, at, contactId, name, outlet, campaignId }] }`, newest first |
| 3 | `GET /outreach/contacts?status=&template=&segment=&priority=&language=&tag=&q=&limit=200&offset=0` | | `{ total, items: [contact] }`. Only the set filters are sent. `total` counts everything the filter matches, not the page. |
| 4 | `POST /outreach/contacts/{id}` | any of `{ status, holdReason, template, language, firstName, note, tags, preview }` — only the fields that changed | `204` |
| 5 | `POST /outreach/contacts/delete` | `{ ids: [id], suppress: true }` | 2xx (`{ deleted }` is not read) |
| 6 | `POST /outreach/contacts` | `{ mode: "fill" \| "replace", contacts: [contact to add] }`, at most `importBatch` a request | `{ created, updated, held: [{ email, reason }], skipped: [{ email, reason }] }` |
| 7 | `GET /outreach/campaigns` | | `{ items: [campaign] }` |
| 8 | `POST /outreach/campaigns` (who would get it) | `{ name, template, dailyLimit, onePerOutlet, dryRun: true, filter }` | `{ total, byTemplate: { key: n }, byLanguage: { code: n }, skipped: { reason: n }, sample: [{ id, email, name, outlet, template, language, priority }] }` |
| 9 | `POST /outreach/campaigns` (create a draft) | the same with `dryRun: false` | `{ id, queued, byTemplate, byLanguage, skipped }` |
| 10 | `GET /outreach/campaigns/{id}` | | `{ campaign, messages: [{ id, contactId, email, name, outlet, priority, country, template, language, status, subject, error, queuedAt, sentAt, deliveredAt, contactStatus }] }`; `404` for an unknown id |
| 11 | `POST /outreach/campaigns/{id}/start` | `{}` | `204`. `409` with the reason when something blocks sending or the campaign is not a draft or paused. Resume is this route too. |
| 12 | `POST /outreach/campaigns/{id}/pause` | `{}` | `204` |
| 13 | `POST /outreach/campaigns/{id}/cancel` | `{}` | `204` |
| 14 | `POST /outreach/campaigns/{id}/limit` | `{ dailyLimit: n }`, a whole number from 1 to 5,000 | `204`; `409` when the campaign is closed |
| 15 | `GET /outreach/templates` | | `{ items: [{ key, language, subject, audience }], languages?: [code] }`. One item per template and language; the English one (`language: "en"`) gives the subject and "For" shown in the list. Other fields (`name`, `body`, `why`, `variables`) are ignored. |
| 16 | `POST /outreach/preview` | `{ template, language, contactId: id \| null }` (`null`: a sample contact) | `{ to, subject, html, text }` |
| 17 | `POST /outreach/test` | `{ to, template, language, contactId: id \| null }` | `{ ok, error }`. `ok: false` with `error` is shown as "Not sent: …". |
| 18 | `GET /outreach/suppressions?limit=1000` and `&q=<text>` | | `{ total, items: [{ email, reason, detail, createdAt }] }`, newest first. `total` is the size of the whole list, also when `q` is set; `q` matches inside the address. |
| 19 | `POST /outreach/suppressions` | `{ emails: [address or bare domain], reason: "manual", detail: "Added by you" }`, at most 200 a request | `{ added }` |
| 20 | `POST /outreach/suppressions/delete` | `{ emails: [string] }` | 2xx (`{ removed }` is not read) |

A `limit` above what the backend allows should be lowered by the backend, not refused: the screen asks for 200 contacts and 1,000 do-not-contact entries.

**contact** (routes 3 and 6): `{ id, email, name, firstName, outlet, segment, template, priority, language, country, genre, website, source, sourceUrl, note, tags: [], status, holdReason, lastContactedAt }` and, with the preview feature, `preview`. `status` is one of `new`, `hold`, `contacted`, `replied`, `bounced`, `complained`, `unsubscribed`; `priority` is `A`, `B`, `C` or empty.

**Editing a contact** (route 4). The screen sends `{ status: "hold", holdReason }`, `{ status: "new" }` (release), `{ status: "replied" }`, `{ status: "unsubscribed" }` (which must also put the address on the do-not-contact list), `{ preview }`, or an edit with any of `firstName`, `template`, `language`, `note` (text; an empty string clears the field, except `language`, which is never sent empty) and `tags` (the whole new list, lower case). Unknown fields should be ignored.

**filter** (routes 8 and 9) is one of two shapes, and nothing else is ever in it — the reference backends refuse an unknown field with `400`:

```
{ "contactIds": [id, …] }
{ "tags": [], "excludeTags": [], "statuses": ["new"], "templates": [], "priorities": [], "languages": [] }
```

An empty list means "any". `template` beside it is `null` (each contact's own template) or one key for everyone; `onePerOutlet` keeps one contact per outlet; `dailyLimit` is 1 to 5,000. When nothing matches, answer `400` with the reason.

### The summary (route 1)

```
settings: { transport, from, replyTo, region, configurationSet, dailyLimit, intervalSeconds, hours,
            blockers: [string], warnings: [string], pauseBounceRate, pauseAfterComplaints }
contacts: { total, byStatus: { <status>: n }, bySegment: [{ key, total, fresh }], byTemplate: [{ key, total, fresh }] }
suppressions: n
sentToday: n
last30: { sent, delivered, bounced, complained, failed, unsubscribed, softBounces }
campaigns: [campaign]
deliverability: { outreach: [{ date, sent, bounced, complained }],
                  account: null | [{ date, sent, bounces, complaints, rejects }],
                  accountError: string | null }
ses: null | { productionAccess, sendingEnabled, enforcementStatus, max24HourSend, sentLast24Hours, maxSendRate }
sesError: string | null
```

- `settings.blockers` is what stops all sending (a missing sender address, a missing postal address). While it has an entry, "Next step" shows the list and offers no Start or Resume. `warnings` is shown as "Worth knowing".
- `settings.transport` is `"ses"`, `"log"` (nothing leaves the backend) or your own name for how mail goes out. `pauseBounceRate` is a fraction (0.11 for 11 %).
- A group without a segment or template has `key: "—"`; the screen leaves it out of its lists.
- The two kinds of deliverability row spell their counts differently, as both reference backends do: your own outreach says `bounced` and `complained`, the mail account says `bounces` and `complaints`.
- Everything about Amazon is optional. Without `ses` there is no account badge; without `ses`, `deliverability.account` and `accountError` the "Whole mail account" block is not drawn at all. A backend that sends some other way leaves all three out.

**campaign** (routes 1, 7 and 10): `{ id, name, template, status, dailyLimit, pausedReason, queued, sent, delivered, bounced, complained, failed, sentToday }`. `status` is `draft`, `sending`, `paused`, `done` or `cancelled`. `queued` is what is still to go out; `pausedReason` says why a campaign paused itself ("1 complaint (the limit is 1).").

### Optional additions

Neither reference backend needs to change for the plugin. A backend may add two fields to the summary to say things the screen otherwise works out:

- `languages: ["en", "de", …]` — the languages a contact can have and a campaign can pick. Without it the screen takes `languages` from route 15 (the Tuneping API has it), and without that the distinct `language` of the templates, English first (the Tapelark backend).
- `features: ["preview"]` — optional parts the backend supports.

The one optional part today is **`preview`**: a per-contact link to a preview website made for that contact (the contact field `preview`, an absolute `https://` address; `""` clears it). The screen then shows the link, a "Site link" button and the CSV column. It is on when the option `features.preview` is `true`, when the summary lists it, or when a contact in the list carries a `preview` field at all (null counts). `features.preview: false` switches it off whatever the backend says.

### Routes the screen never calls

A backend that sends needs two more, which belong to the public and to the mail provider, not to this screen: the unsubscribe page behind the link in every email, and the receiver of bounce and complaint reports (for Amazon SES, the SNS endpoint). Both reference backends also accept a second, narrower key for scripts that add contacts and run campaigns; the screen does not use it.

### What the two reference backends do

Where they differ, the screen works with either.

| | Tuneping API | Tapelark backend |
|---|---|---|
| Base | `…/v1` | no prefix |
| A refused credential | `401 { "error": "Sign in as the owner…" }` | `401`, no body |
| An unknown contact or campaign | `404 { "error": … }` | `404`, no body |
| Languages | `languages` in route 15 | from the templates' own `language` |
| `preview` on a contact | never | always (`null` or the address) |
| Largest request | 5,000 contacts in route 6 | the same; other routes take small bodies only, which is why route 19 goes in batches of 200 |
| Static admin token | accepted beside the GitHub sign-in | accepted only when no admin repository is set |

## Migrating a site-local copy

Sites that carried their own `plugins/outreach/` (version 1.0.0) take the built-in instead.

**From engine 1.27.0 the folder name `plugins/outreach/` belongs to the engine.** That has two consequences, whether or not you do anything:

- **An engine update overwrites your files in it.** `npm run update` (and the update workflow) writes the engine's `plugin.json`, `admin.js`, `admin.css`, `lib/*.js` and `README.md` into `plugins/outreach/`, replacing files of the same name without asking whether you changed them: the site had no engine version of them to compare against. The update's report lists them apart, as "claimed", and reverting the update's pull request puts your files back. Files of yours under other names in that folder are left alone, and nothing loads them any more.
- **The admin's Plugins screen offers "Update"** for a copy at version 1.0.0, and that replaces the whole folder with the built-in.

So a change you made to your copy does not survive, and the place for a site's differences is now `pluginOptions.outreach`. To migrate on purpose:

1. Delete `plugins/outreach/` from the site and update the engine (or press Update on the Plugins screen). `"outreach"` stays in `plugins`.
2. Set the options that your copy had hardcoded:

| Site | `pluginOptions.outreach` |
|---|---|
| A press list (Tuneping, Tapelark) | `{ "storagePrefix": "tuneping", "defaultTags": "wave-1", "defaultExcludeTags": "outlet-second", "csvColumns": { "outlet": ["show", "publication", "outlet / show"] }, "templatesHint": "<where your templates live>" }` — `storagePrefix` is the word the copy used (`tuneping`, `tapelark`), so the remembered tab and test address carry over |
| The Tapelark copy, as well | `"features": { "preview": true }`. Set it: without it the site link and the CSV's Preview column are on only after a contact carrying `preview` has been listed in that page load, so an import made before the list has shown anyone would ask about the Preview column instead of reading it. |
| A backend with the template routes elsewhere and smaller requests | `{ "paths": { "preview": "/outreach/templates/preview", "test": "/outreach/templates/test" }, "importBatch": 200 }` |

3. Check what changed for you. The fifth tab's address is `do-not-contact` (a remembered `suppressions` still opens it). The New campaign form no longer starts with `wave-1` unless `defaultTags` says so. The CSV importer no longer reads the press words "show" and "publication" unless `csvColumns` lists them; it asks before importing a file with a column it does not read. Set the options in the same change as the engine update, not after it. The campaign button reads "Cancel campaign", and its question is "Drop the rest of …?". The storage keys start with the page's host unless `storagePrefix` is set, so the tab and the test address are remembered afresh.

The backend does not change.

## Files

| File | What it holds |
|---|---|
| `plugin.json` | the manifest: the screen, the files to publish, the option defaults |
| `admin.js` | the screen: the summary through the admin's `dataScreen`, the tabs, the refresh loop |
| `admin.css` | all of its styling; every selector starts with an `outreach` class |
| `lib/core.js` | everything without a page: options, addresses, "Next step", languages, CSV, request bodies, the refresh timer |
| `lib/ui.js` | the shared blocks: tables that stack on a phone, small forms, the tab list, keeping the keyboard focus |
| `lib/overview.js`, `contacts.js`, `campaigns.js`, `templates.js`, `suppressions.js` | one tab each |

Tests: `tests/outreach.test.js`, against `tests/fixtures/outreach/tuneping.json` and `tapelark.json`. The fixtures are written by hand from the two backends' route code (field names, error shapes, timestamp formats); they are not captures of live answers.

## Known limits

- **A site served under a sub-path** (`site.basePath`, every GitHub project page): the admin cannot load any plugin's screen there yet, this one included, because the engine publishes a screen's module and stylesheet with addresses from the root (`/plugins/outreach/admin.js`). It is an engine limit, not this plugin's; at the root of a domain the screen works.
- **Browsers:** the stylesheet uses container queries and `:has()`: Safari 16+, Chrome 105+, Firefox 121+.
- **Following a link in place** needs `history.pushState`; without it every tab change opens the screen afresh, which is slower but the same screen.
