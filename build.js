#!/usr/bin/env node
// build.js — the entry point. `node build.js` builds the site into dist/;
// `node build.js --watch` also serves it on http://localhost:4000 and
// rebuilds on change. See cms-spec.md §6 for the pipeline.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { render } from './lib/template.js';
import { slugify, deepMerge, dateLocale } from './lib/util.js';
import { renderMarkdown } from './lib/markdown.js';
import { makeItem, sortItems, validateConfig, ContentError } from './lib/content.js';
import { activeLanguages, splitLangSuffix, stringsFor, localizedCollections, localizedNav } from './lib/i18n.js';
import { sitemapXml, rssXml, robotsTxt, redirectsFile, redirectHtml, apiFiles, searchIndex, llmsTxt } from './lib/outputs.js';
import { loadPlugins, runHook, runRenderHook, clientAssets, adminScreens, adminOptions } from './lib/plugins.js';

/** Scan every collection folder on disk into validated, sorted items. Drafts are
    excluded. Translations (about.fr.md, §5.4) load beside their default items. */
function loadContent(root, config) {
  const languages = activeLanguages(config.site);
  const collections = {};
  const translations = {}; // collection name → translated items (language ≠ default)
  let draftCount = 0;
  for (const [name, def] of Object.entries(config.collections)) {
    const dir = path.join(root, def.path);
    if (!fs.existsSync(dir)) {
      throw new ContentError(def.path, null, `folder not found — create it (mkdir -p ${def.path}) or fix the "path" of collection "${name}" in site.config.json`);
    }
    const items = [];
    const translated = [];
    const defaultSlugs = new Set(); // includes drafts — for the orphan check below
    for (const entry of fs.readdirSync(dir).sort()) {
      if (!entry.endsWith('.md')) continue;
      const file = `${def.path}/${entry}`;
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      const { base, lang } = splitLangSuffix(entry.slice(0, -3), languages);
      if (lang === config.site.language) throw new ContentError(file, null, `"${lang}" is the default language — it lives in ${base}.md; delete or rename this file`);
      if (!lang && languages.length && base.includes('.')) throw new ContentError(file, null, `".${base.split('.').pop()}" is not one of site.languages (${languages.join(', ')}) — add the code there or rename the file`);
      const item = makeItem(source, { file, slug: base, collection: name, def, language: dateLocale(config.site, lang || config.site.language) });
      if (languages.length) item.language = lang || config.site.language;
      if (lang) {
        if (item.url) item.url = `/${lang}${item.url}`;
        if (item.draft === true) draftCount++; else translated.push(item);
      } else {
        defaultSlugs.add(base);
        if (languages.length && item.url && languages.includes(item.url.split('/')[1])) {
          throw new ContentError(file, null, `its URL ${item.url} starts with the language code "${item.url.split('/')[1]}" — that path belongs to translated pages; rename the file`);
        }
        if (item.draft === true) draftCount++; else items.push(item);
      }
    }
    for (const t of translated) {
      if (!defaultSlugs.has(t.slug)) throw new ContentError(t.file, null, `translation without an original — create ${def.path}/${t.slug}.md or rename this file`);
    }
    const published = new Set(items.map((i) => i.slug));
    translations[name] = translated.filter((t) => published.has(t.slug)); // a drafted original drafts its translations too
    draftCount += translated.length - translations[name].length;
    collections[name] = sortItems(items, def);
    for (const item of collections[name]) {
      const langs = translations[name].filter((t) => t.slug === item.slug).map((t) => t.language).sort();
      if (langs.length) item.translations = langs;
    }
  }
  return { collections, translations, draftCount };
}

/** Read every *.html template in a theme into { name: source }. */
function loadTheme(root, themeName) {
  const themeDir = path.join(root, 'themes', themeName);
  const templatesDir = path.join(themeDir, 'templates');
  if (!fs.existsSync(templatesDir)) throw new ContentError(`themes/${themeName}`, null, `theme "${themeName}" not found — check "site.theme" in site.config.json or create themes/${themeName}/templates/`);
  const readHtml = (dir) => {
    const out = {};
    if (fs.existsSync(dir)) for (const e of fs.readdirSync(dir)) if (e.endsWith('.html')) out[e.slice(0, -5)] = fs.readFileSync(path.join(dir, e), 'utf8');
    return out;
  };
  const stringsPath = path.join(themeDir, 'strings.json');
  const strings = fs.existsSync(stringsPath) ? JSON.parse(fs.readFileSync(stringsPath, 'utf8')) : {};
  return { themeDir, templates: readHtml(templatesDir), partials: readHtml(path.join(templatesDir, 'partials')), strings };
}

/** Read every data/*.json into { navigation: …, redirects: …, … }. */
function loadData(root) {
  const dir = path.join(root, 'data');
  const data = {};
  if (!fs.existsSync(dir)) return data;
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json')) continue;
    try { data[entry.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8')); }
    catch (err) { throw new ContentError(`data/${entry}`, null, `invalid JSON — ${err.message}`); }
  }
  return data;
}

/** Render one page: its own template, then the result into base.html's {{{ body }}} slot. */
function renderPage(theme, templateName, context) {
  const source = theme.templates[templateName];
  if (!source) throw new ContentError(`themes/${context.site.theme || ''}/templates/${templateName}.html`, null, `template "${templateName}" not found in the theme`);
  const body = render(source, context, theme.partials);
  return render(theme.templates.base, { ...context, body }, theme.partials);
}

/**
 * Build the site. Pure function of the files on disk: same input, same output.
 * @param {{root?: string, outDir?: string, quiet?: boolean}} [options]
 */
export async function build({ root = process.cwd(), outDir, quiet = false } = {}) {
  const started = performance.now();
  outDir ||= path.join(root, 'dist');

  const configPath = path.join(root, 'site.config.json');
  if (!fs.existsSync(configPath)) throw new ContentError('site.config.json', null, 'not found — every site needs one at the repo root');
  // Engine defaults (§14.3): the user's sparse config layers over config.defaults.json,
  // so new features ship with working defaults without ever editing the user's file.
  const defaultsPath = path.join(root, 'config.defaults.json');
  const defaults = fs.existsSync(defaultsPath) ? JSON.parse(fs.readFileSync(defaultsPath, 'utf8')) : {};
  const config = validateConfig(deepMerge(defaults, JSON.parse(fs.readFileSync(configPath, 'utf8'))));
  const site = config.site;
  const plugins = await loadPlugins(root, config);
  const assets = clientAssets(plugins, config.services);
  // Customizer tokens (§10.5): user overrides from config.theme.tokens are
  // injected after theme.css, so theme upgrades never touch user tweaks.
  // site.noindex: every page asks search engines not to list it (a preview or staging site).
  if (site.noindex) assets.head += '<meta name="robots" content="noindex">\n';
  const tokens = Object.entries(config.theme?.tokens || {});
  if (tokens.length) {
    assets.head += `<style id="theme-tokens">:root{${tokens.map(([name, value]) => `${name}:${value}`).join(';')}}</style>\n`;
  }
  // basePath (§6, C6): serve under a subpath, e.g. GitHub project Pages at
  // /<repo>/. Prefixes root-relative href/src (not protocol-relative "//").
  const basePath = (site.basePath || '').replace(/\/$/, '');
  const inject = (html) => {
    const end = html.lastIndexOf('</body>'); // the last one closes the page; an earlier "</body>" is text inside an inline script
    if (end >= 0) html = html.slice(0, end) + assets.body + html.slice(end);
    html = html.replace('</head>', `${assets.head}</head>`);
    return basePath ? html.replace(/\b(href|src)="\/(?!\/)/g, `$1="${basePath}/`) : html;
  };
  const data = loadData(root);
  const theme = loadTheme(root, site.theme);
  if (!theme.templates.base) throw new ContentError(`themes/${site.theme}/templates/base.html`, null, 'not found — every theme needs a base.html with a {{{ body }}} slot');
  const siteApi = { config, data, collections: null }; // the object every hook receives
  await runHook(plugins, 'init', siteApi);
  const languages = activeLanguages(site);
  const { collections, translations, draftCount } = loadContent(root, config);
  siteApi.collections = collections;
  const warnings = [];

  // A theme change must never break the build (§10.4): a collection naming a
  // template this theme lacks falls back to a generic one + warns, not fails.
  for (const [name, def] of Object.entries(config.collections)) {
    for (const [key, fallback] of [['template', 'page'], ['listTemplate', 'list']]) {
      if (!def[key] || theme.templates[def[key]]) continue;
      warnings.push(`collection "${name}": theme "${site.theme}" has no "${def[key]}" template — rendering with "${fallback}". Left over from another theme's starter? Remove the collection or switch themes back.`);
      def[key] = fallback;
    }
  }

  // Feeds, rendered Markdown, tag links — computed before any page renders.
  const feeds = Object.entries(config.collections)
    .filter(([, def]) => def.rss)
    .map(([name, def]) => ({ name, listUrl: def.listUrl || '/', feedUrl: `${def.listUrl || '/'}rss.xml` }));
  for (const [name, def] of Object.entries(config.collections)) {
    for (const item of [...collections[name], ...translations[name]]) {
      await runHook(plugins, 'transformContent', item, siteApi); // plugins may mutate items
      item.content = renderMarkdown(item.body);
      if (Array.isArray(item.tags) && def.listUrl) {
        item.tagLinks = item.tags.map((tag) => ({ name: tag, url: `${def.listUrl}tag/${slugify(tag)}/` }));
      }
      if (def.render && !item.description) warnings.push(`${item.file}: no "description" — search engines and link previews will improvise one`);
    }
  }

  // Shared template context. `nav` gets a per-page copy with `current` set.
  const navigation = Array.isArray(data.navigation) ? data.navigation : [];
  const strings = stringsFor(site.language, site.language, theme.strings, data);
  // Translated list pages (§5.4): /<lang><listUrl> exists for each language that translates at least one of
  // the collection's items. `lists.<name>` is the list's URL in the page's language, for theme links to it.
  const listLangs = (name) => languages.filter((l) => l !== site.language && translations[name].some((t) => t.language === l));
  const listsFor = (lang) => Object.fromEntries(Object.entries(config.collections).filter(([, def]) => def.listUrl)
    .map(([name, def]) => [name, listLangs(name).includes(lang) ? `/${lang}${def.listUrl}` : def.listUrl]));
  const baseContext = { site, data, collections, strings, lists: listsFor(site.language), feeds: feeds.map((f) => f.feedUrl) };
  const navFor = (url, entries = navigation) => entries.map((entry) => ({ ...entry, current: entry.url === url }));
  // hreflang alternates (§5.4): every language version of a page, incl. itself —
  // only for pages that actually have translations, so monolingual output is untouched.
  const alternatesFor = (item) => item?.translations
    && [{ lang: site.language, url: item.url }, ...item.translations.map((l) => ({ lang: l, url: `/${l}${item.url}` }))];

  const pages = new Map();    // output path (dist-relative) → html
  const pageMeta = new Map(); // output path → page context (for renderPage hooks)
  const emit = (url, html, page) => {
    const file = path.join(url.slice(1), 'index.html');
    pages.set(file, html);
    if (page) pageMeta.set(file, page);
  };
  const sitemapEntries = [];
  siteApi.renderPage = (templateName, context) => // lets plugins emit themed pages
    inject(renderPage(theme, templateName, { ...baseContext, nav: navFor(context.page?.url ?? null), ...context }));

  // A page may override its collection's template with a frontmatter `template:`
  // (e.g. `template: landing`); an unknown or reserved name falls back to the
  // collection's template — never fails, like the theme-mismatch fallback above (§10.4).
  const templateFor = (item, def) => item.template && item.template !== 'base' && theme.templates[item.template] ? item.template : def.template;

  // Item pages. Data-only collections (render: false) emit none — their items
  // stay in the `collections` context for templates but have no URL of their own.
  for (const [name, def] of Object.entries(config.collections)) {
    if (!def.render) continue;
    for (const item of collections[name]) {
      emit(item.url, renderPage(theme, templateFor(item, def), { ...baseContext, page: item, nav: navFor(item.url), alternates: alternatesFor(item) }), item);
      sitemapEntries.push({ loc: site.url + item.url, lastmod: item.date });
    }
  }

  // Translated item pages (§5.4): /<lang>/<default-path>/, only where a translation
  // file exists — no ghost pages. Each renders with that language's strings, a merged
  // per-language collections view, and nav URLs localized per entry when translated.
  const locales = new Map(); // lang → { context, nav }, reused by the translated list pages below
  for (const lang of languages.filter((l) => l !== site.language)) {
    const localized = {
      ...baseContext,
      site: { ...site, language: lang }, // so <html lang="{{ site.language }}"> is right
      strings: stringsFor(lang, site.language, theme.strings, data),
      collections: localizedCollections(collections, translations, lang),
      lists: listsFor(lang),
    };
    const urls = new Set([...Object.values(translations).flat().filter((t) => t.language === lang).map((t) => t.url), ...Object.values(localized.lists)]);
    const localNav = localizedNav(navigation, data[`navigation.${lang}`], lang, urls);
    locales.set(lang, { context: localized, nav: localNav });
    for (const [name, def] of Object.entries(config.collections)) {
      if (!def.render) continue;
      for (const item of translations[name].filter((t) => t.language === lang)) {
        const original = collections[name].find((i) => i.slug === item.slug);
        emit(item.url, renderPage(theme, templateFor(item, def), { ...localized, page: item, nav: navFor(item.url, localNav), alternates: alternatesFor(original) }), item);
        sitemapEntries.push({ loc: site.url + item.url, lastmod: item.date });
      }
    }
  }

  // List pages with pagination, and tag pages for collections whose items have tags. A language that
  // translates at least one item gets the list too (the merged view: complete, in the default order),
  // titled by the collection's `labels.<lang>`; tag pages stay default-language only.
  for (const [name, def] of Object.entries(config.collections)) {
    if (!def.listUrl) continue;
    const langs = listLangs(name);
    const versions = langs.length ? [{ lang: site.language, url: def.listUrl }, ...langs.map((lang) => ({ lang, url: `/${lang}${def.listUrl}` }))] : null;
    const lists = [{ url: def.listUrl, items: collections[name], title: def.label, versions }];
    for (const lang of langs) {
      lists.push({ url: `/${lang}${def.listUrl}`, items: locales.get(lang).context.collections[name], title: def.labels?.[lang] ?? def.label, versions, locale: locales.get(lang) });
    }
    const tags = [...new Set(collections[name].flatMap((i) => i.tagLinks || []).map((t) => JSON.stringify(t)))].map((t) => JSON.parse(t));
    for (const tag of tags) {
      lists.push({ url: tag.url, items: collections[name].filter((i) => i.tags?.includes(tag.name)), title: `${def.label} tagged “${tag.name}”`, tag: tag.name });
    }
    for (const list of lists) {
      const pageCount = Math.max(1, Math.ceil(list.items.length / def.pageSize));
      for (let n = 1; n <= pageCount; n++) {
        const url = n === 1 ? list.url : `${list.url}page/${n}/`;
        const pagination = { page: n, totalPages: pageCount, multiple: pageCount > 1, newer: n > 1 ? (n === 2 ? list.url : `${list.url}page/${n - 1}/`) : null, older: n < pageCount ? `${list.url}page/${n + 1}/` : null };
        const context = {
          ...(list.locale?.context ?? baseContext),
          page: { title: list.title, url },
          nav: navFor(url, list.locale?.nav),
          items: list.items.slice((n - 1) * def.pageSize, n * def.pageSize),
          pagination,
          tag: list.tag,
          alternates: list.versions?.map((v) => ({ lang: v.lang, url: n === 1 ? v.url : `${v.url}page/${n}/` })),
        };
        emit(url, renderPage(theme, def.listTemplate, context), context.page);
        sitemapEntries.push({ loc: site.url + url });
      }
    }
  }

  // 404 page and redirect fallbacks.
  const notFoundPage = { title: strings.notFoundTitle };
  pages.set('404.html', renderPage(theme, '404', { ...baseContext, page: notFoundPage, nav: navFor(null) }));
  pageMeta.set('404.html', notFoundPage);

  // Inject plugin client assets, then let renderPage hooks post-process each page.
  for (const [file, html] of pages) {
    if (!pageMeta.has(file)) continue; // redirect fallbacks aren't real pages
    pages.set(file, await runRenderHook(plugins, pageMeta.get(file), inject(html), siteApi));
  }
  const redirects = data.redirects || {};
  for (const [from, to] of Object.entries(redirects)) {
    pages.set(path.join(from.slice(1), 'index.html'), redirectHtml(basePath + to));
  }

  // Non-HTML outputs, including the static read-only JSON API (§6 step 8).
  const files = new Map(pages);
  files.set('sitemap.xml', sitemapXml(sitemapEntries));
  files.set('robots.txt', robotsTxt(site.url, { noindex: site.noindex }));
  if (Object.keys(redirects).length) files.set('_redirects', redirectsFile(redirects));
  for (const feed of feeds) {
    files.set(path.join(feed.feedUrl.slice(1)), rssXml(site, feed.feedUrl, feed.listUrl, collections[feed.name]));
  }
  for (const [file, json] of apiFiles(config, data, collections, translations, adminScreens(plugins), adminOptions(plugins))) files.set(file, json);
  files.set('search-index.json', searchIndex(collections, translations));
  files.set('llms.txt', llmsTxt(config, collections));

  // Everything rendered without errors — only now touch dist/ (§5.2: never half-deploy).
  fs.rmSync(outDir, { recursive: true, force: true });
  for (const [file, contents] of files) {
    const target = path.join(outDir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
  const assetsDir = path.join(theme.themeDir, 'assets');
  if (fs.existsSync(assetsDir)) fs.cpSync(assetsDir, path.join(outDir, 'assets'), { recursive: true });
  const mediaDir = path.join(root, 'media');
  if (fs.existsSync(mediaDir)) fs.cpSync(mediaDir, path.join(outDir, 'media'), { recursive: true });
  for (const { from, to } of assets.copies) {
    fs.mkdirSync(path.dirname(path.join(outDir, to)), { recursive: true });
    fs.copyFileSync(from, path.join(outDir, to));
  }
  copyAdmin(root, outDir);
  // A custom domain (anything but *.github.io) needs a CNAME in the output so Pages serves it (C6).
  const host = new URL(site.url).host;
  if (host && !host.endsWith('.github.io')) fs.writeFileSync(path.join(outDir, 'CNAME'), `${host}\n`);
  await runHook(plugins, 'afterBuild', outDir, siteApi);
  stampCacheBust(outDir);

  const report = { pages: pages.size, files: files.size, draftCount, warnings, bytes: dirSize(outDir), ms: Math.round(performance.now() - started) };
  if (!quiet) printReport(report, outDir);
  return report;
}

/**
 * Copy the admin app into dist/, plus the isomorphic lib modules and the
 * marked ESM bundle it imports — so the editor's preview renders with the
 * exact code the build uses (§10.2).
 */
function copyAdmin(root, outDir) {
  const adminDir = path.join(root, 'admin');
  if (!fs.existsSync(adminDir)) return;
  fs.cpSync(adminDir, path.join(outDir, 'admin'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'admin', 'lib'), { recursive: true });
  for (const module of ['util.js', 'template.js', 'markdown.js', 'content.js', 'i18n.js']) {
    fs.copyFileSync(path.join(root, 'lib', module), path.join(outDir, 'admin', 'lib', module));
  }
  const marked = fileURLToPath(import.meta.resolve('marked'));
  fs.mkdirSync(path.join(outDir, 'admin', 'vendor'), { recursive: true });
  fs.copyFileSync(marked, path.join(outDir, 'admin', 'vendor', 'marked.esm.js'));
}

function dirSize(dir) {
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile()).reduce((total, e) => total + fs.statSync(path.join(e.parentPath, e.name)).size, 0);
}

/** Cache-bust (§6): version every CSS/JS URL with a content hash so browsers refetch changed assets without a hard refresh. Deterministic: same assets → same v. */
function stampCacheBust(outDir) {
  const files = fs.readdirSync(outDir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();
  const hash = createHash('sha256');
  for (const p of files) if (/\.(css|js)$/.test(p)) hash.update(fs.readFileSync(p));
  const v = hash.digest('hex').slice(0, 8);
  const bust = (s, p) => p.endsWith('.html')
    ? s.replace(/\b(href|src)="([^"]+\.(?:css|js))"/g, `$1="$2?v=${v}"`).replace(/(["'])(\.?\/[^"']*marked\.esm\.js)(["'])/g, `$1$2?v=${v}$3`)
    // Static imports and the one dynamic import (the demo module, loaded on demand).
    : s.replace(/(\b(?:from|import)\s*\(?\s*["'])((?:\.\.?\/)[^"']+\.js)(["'])/g, `$1$2?v=${v}$3`);
  // Modules that import their siblings by relative URL: the admin's own, and what plugins publish (§9: an admin screen split over "files").
  const modules = (p) => p.endsWith('.js') && (p.includes(`${path.sep}admin${path.sep}`) || p.startsWith(path.join(outDir, 'plugins') + path.sep));
  for (const p of files) if (p.endsWith('.html') || modules(p)) fs.writeFileSync(p, bust(fs.readFileSync(p, 'utf8'), p));

  // A plugin's admin module (§9) is the one script URL that reaches a browser
  // from JSON rather than from HTML: the admin imports it on demand, by the URL
  // in api/site.json. Everything above misses it, which left it the single
  // asset a deploy could not refresh — a CDN or browser could serve the old
  // module for as long as its TTL, and only a manual hard refresh fixed that.
  const siteApi = path.join(outDir, 'api', 'site.json');
  if (fs.existsSync(siteApi)) {
    const site = JSON.parse(fs.readFileSync(siteApi, 'utf8'));
    if (site.adminScreens?.length) {
      for (const screen of site.adminScreens) for (const key of ['module', 'css']) if (screen[key]) screen[key] = `${screen[key]}?v=${v}`;
      fs.writeFileSync(siteApi, JSON.stringify(site, null, 2) + '\n');
    }
  }
}

function printReport(report, outDir) {
  const size = report.bytes < 1024 * 1024 ? `${(report.bytes / 1024).toFixed(1)} KB` : `${(report.bytes / 1024 / 1024).toFixed(1)} MB`;
  console.log(`✓ built ${report.pages} pages (${report.files} files, ${size}) into ${path.relative(process.cwd(), outDir) || '.'} in ${report.ms}ms`);
  if (report.draftCount) console.log(`  ${report.draftCount} draft${report.draftCount > 1 ? 's' : ''} skipped`);
  for (const warning of report.warnings) console.log(`  ⚠ ${warning}`);
}

// ---------------------------------------------------------------------------
// Dev server + watch mode (only used by `node build.js --watch`).

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.pdf': 'application/pdf',
};

function serve(outDir, port) {
  http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    let file = path.normalize(path.join(outDir, url));
    if (!file.startsWith(outDir)) { res.writeHead(403).end(); return; }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) {
      const notFound = path.join(outDir, '404.html');
      res.writeHead(404, { 'content-type': MIME['.html'] });
      res.end(fs.existsSync(notFound) ? fs.readFileSync(notFound) : 'Not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  }).listen(port, () => console.log(`serving on http://localhost:${port}`));
}

function watch(root, outDir) {
  const ignored = ['dist', 'node_modules', '.git'];
  let timer = null;
  fs.watch(root, { recursive: true }, (event, file) => {
    if (!file || ignored.some((dir) => file === dir || file.startsWith(dir + path.sep))) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      console.log(`\nchanged: ${file}`);
      await build({ root, outDir }).catch((err) => console.error(`✖ ${err.message}`)); // keep watching
    }, 100);
  });
  console.log('watching for changes…');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const root = process.cwd();
  const outDir = path.join(root, 'dist');
  await build({ root, outDir }).catch((err) => { console.error(`✖ build failed\n  ${err.message}`); process.exit(1); });
  if (process.argv.includes('--watch')) {
    serve(outDir, Number(process.env.PORT) || 4000);
    watch(root, outDir);
  }
}
