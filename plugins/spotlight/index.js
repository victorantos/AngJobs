// spotlight — banners for your own product, a friend's project or a sponsor.
//
//   "pluginOptions": { "spotlight": {
//     "collections": ["posts"], "show": "lamp",
//     "banners": { "lamp": { "url": "https://lamp.example/", "title": "Lamp",
//       "text": "A desk lamp for your desktop.", "button": "Try it free" } } } }
//
// A banner goes at the end of every page of "collections", and wherever a page
// says [[spotlight:lamp]] in a paragraph of its own, or a template says
// <!-- spotlight:lamp -->. Everything is built into the page: no script, no
// third party, nothing stored. A banner with a "folder" brings its own look:
// banner.html (plain's template syntax), banner.css, and any fonts or pictures.

import fs from 'node:fs';
import path from 'node:path';
import { render } from '../../lib/template.js';
import { escapeHtml } from '../../lib/util.js';

const MARKER = /<p>\s*\[\[spotlight(?::([a-z0-9-]+))?\]\]\s*<\/p>|<!--\s*spotlight(?::([a-z0-9-]+))?\s*-->/g;
const WHERE = 'pluginOptions.spotlight.banners';
const TEXTS = ['url', 'title', 'text', 'button', 'image', 'alt', 'label'];

/** A value in the page's language: "Hello", or { "en": "Hello", "de": "Hallo" } with the site's language as the fallback. */
export function inLanguage(value, language, fallback) {
  if (value === null || typeof value !== 'object') return value ?? '';
  return value[language] ?? value[fallback] ?? '';
}

/** Which of the names a page shows. It depends on the page's address alone, so every build picks the same one. */
export function pick(names, url) {
  let sum = 0;
  for (const char of String(url)) sum = (sum * 31 + char.codePointAt(0)) >>> 0;
  return names[sum % names.length];
}

const listOf = (value) => (Array.isArray(value) ? value : value ? [value] : []);

/** Stop the build on a banner that could not work, with the fix. */
export function check(options, languages) {
  const banners = options.banners || {};
  for (const name of listOf(options.show)) {
    if (!banners[name]) throw new Error(`"show" names "${name}", but there is no such banner — add it under ${WHERE} in site.config.json`);
  }
  for (const [name, banner] of Object.entries(banners)) {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`banner "${name}": use lowercase letters, digits and hyphens for the name at ${WHERE} in site.config.json`);
    for (const language of languages) {
      const url = inLanguage(banner.url, language, languages[0]);
      if (!/^(https:\/\/|\/(?!\/))/.test(url)) throw new Error(`banner "${name}" needs a "url" that starts with https://, or a path on this site like /about/ — set it at ${WHERE}.${name}.url in site.config.json`);
      if (!inLanguage(banner.title, language, languages[0])) throw new Error(`banner "${name}" needs a "title" — set it at ${WHERE}.${name}.title in site.config.json`);
    }
    if (banner.folder && !fs.existsSync(path.resolve(banner.folder, 'banner.html'))) throw new Error(`banner "${name}": ${banner.folder}/banner.html doesn't exist — create it, or remove "folder" at ${WHERE}.${name} in site.config.json`);
  }
}

const CARD = `{{#if image}}<img class="spotlight-image" src="{{ image }}" alt="{{ alt }}" loading="lazy" decoding="async">{{/if}}
<span class="spotlight-words"><strong class="spotlight-title">{{ title }}</strong>{{#if text}}<span class="spotlight-text">{{ text }}</span>{{/if}}</span>
{{#if button}}<span class="spotlight-button">{{ button }}</span>{{/if}}`;

/** One banner as HTML, in the page's language. */
export function bannerHtml(name, banner, { language, fallback, basePath = '', pauseLabel = 'Pause the animation' }) {
  const texts = Object.fromEntries(TEXTS.map((key) => [key, inLanguage(banner[key], language, fallback)]));
  for (const key of ['url', 'image']) if (texts[key].startsWith('/')) texts[key] = basePath + texts[key];
  const own = Boolean(banner.folder);
  const context = { ...texts, language, words: { ...banner.words?.[fallback], ...banner.words?.[language] }, files: `${basePath}/plugins/spotlight/${name}` };
  const inside = render(own ? fs.readFileSync(path.resolve(banner.folder, 'banner.html'), 'utf8') : CARD, context);
  // A banner with its own look may move or repeat its words, so it is read out as one sentence instead.
  const said = own ? ` aria-label="${escapeHtml([texts.title, texts.text, texts.button].filter(Boolean).join(' – '))}"` : '';
  const body = own ? `<span class="spotlight-own" aria-hidden="true">${inside}</span>` : inside;
  return `<aside class="spotlight spotlight-${name}${own ? '' : ' spotlight-card'}" aria-label="${escapeHtml(texts.label || texts.title)}">
${texts.label ? `<p class="spotlight-label">${escapeHtml(texts.label)}</p>\n` : ''}<a class="spotlight-link" href="${escapeHtml(texts.url)}" data-cta="spotlight-${name}" data-goatcounter-click="spotlight-${name}"${banner.sponsored ? ' rel="sponsored noopener"' : ''}${said}>${body}</a>
${banner.animated ? `<label class="spotlight-pause"><input type="checkbox" aria-label="${escapeHtml(inLanguage(pauseLabel, language, fallback))}"><span aria-hidden="true"></span></label>\n` : ''}</aside>`;
}

/** Put `section` before the last `closer`, or return null when the page has none. */
function before(html, closer, section) {
  const at = html.lastIndexOf(closer);
  return at === -1 ? null : `${html.slice(0, at)}${section}\n${html.slice(at)}`;
}

export default {
  init(site, options) {
    const { language = 'en', languages = [] } = site.config.site;
    check(options, [language, ...languages.filter((code) => code !== language)]);
  },

  renderPage(page, html, site, options) {
    const { language: fallback = 'en' } = site.config.site;
    const basePath = String(site.config.site.basePath || '').replace(/\/+$/, ''); // this hook runs after the build has prefixed the page's own links
    const banners = options.banners || {};
    const tags = listOf(page?.tags);
    const fits = listOf(options.show).filter((name) => !banners[name].tags || banners[name].tags.some((tag) => tags.includes(tag)));
    const used = new Set();
    const place = (name) => {
      used.add(name);
      return bannerHtml(name, banners[name], { language: page?.language || fallback, fallback, basePath, pauseLabel: options.pauseLabel });
    };

    let out = html.replace(MARKER, (marker, inText, inTemplate) => {
      const name = inText || inTemplate;
      if (!name) return fits.length ? place(pick(fits, page?.url)) : '';
      if (banners[name]) return place(name);
      console.warn(`spotlight: ${page?.url} asks for "${name}", which is not under ${WHERE} in site.config.json`);
      return marker;
    });

    // "file" is set on content items only: list pages and the 404 get a banner from a marker, never by themselves.
    if (!used.size && fits.length && page?.file && page.slug !== 'index' && listOf(options.collections).includes(page.collection) && page.spotlight !== false) {
      const section = place(pick(fits, page.url));
      out = before(out, '</article>', section) ?? before(out, '</main>', section) ?? html;
    }

    const styles = [...used].filter((name) => banners[name].folder && fs.existsSync(path.resolve(banners[name].folder, 'banner.css')))
      .map((name) => `<link rel="stylesheet" href="${basePath}/plugins/spotlight/${name}/banner.css">`).join('\n');
    return styles ? out.replace('</head>', () => `${styles}\n</head>`) : out;
  },

  afterBuild(distPath, site, options) {
    for (const [name, banner] of Object.entries(options.banners || {})) {
      if (!banner.folder) continue;
      fs.cpSync(path.resolve(banner.folder), path.join(distPath, 'plugins', 'spotlight', name), {
        recursive: true,
        filter: (file) => path.basename(file) !== 'banner.html' && !path.basename(file).startsWith('.'),
      });
    }
  },
};
