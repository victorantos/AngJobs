import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlugins, runHook, runRenderHook, clientAssets } from '../lib/plugins.js';
import { build } from '../build.js';

const fixtureRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'site');

test('loadPlugins reads manifests and merges pluginOptions over defaults', async () => {
  const config = { plugins: ['stamp'], pluginOptions: { stamp: { note: 'override' } } };
  const [stamp] = await loadPlugins(fixtureRoot, config);
  assert.equal(stamp.name, 'stamp');
  assert.equal(stamp.options.note, 'override');       // config wins
  assert.equal(stamp.options.unchanged, 'keep');      // manifest default survives
  assert.equal(typeof stamp.hooks.transformContent, 'function');
});

test('an enabled but missing plugin is a clear error', async () => {
  await assert.rejects(loadPlugins(fixtureRoot, { plugins: ['nope'] }),
    /plugins\/nope.*copy the plugin folder in, or remove/s);
});

test('a throwing plugin fails the build with its name in the error', async () => {
  const plugins = [{ name: 'angry', hooks: { init() { throw new Error('boom'); } }, options: {} }];
  await assert.rejects(runHook(plugins, 'init', {}), /plugins\/angry.*"angry" plugin failed in init\(\): boom/s);
});

test('renderPage hooks chain, each receiving the previous HTML', async () => {
  const plugins = [
    { name: 'a', hooks: { renderPage: (page, html) => html + 'A' }, options: {} },
    { name: 'skip', hooks: {}, options: {} },
    { name: 'b', hooks: { renderPage: (page, html) => html + 'B' }, options: {} },
  ];
  assert.equal(await runRenderHook(plugins, {}, 'X', {}), 'XAB');
});

test('clientAssets builds injection HTML in config order and exposes options', async () => {
  const plugins = await loadPlugins(fixtureRoot, { plugins: ['stamp'] });
  const { copies, head, body } = clientAssets(plugins);
  // The admin module, its stylesheet and its sibling module are copied the same way but injected nowhere — the admin loads them on demand.
  assert.deepEqual(copies.map((c) => c.to), ['plugins/stamp/client.js', 'plugins/stamp/client.css', 'plugins/stamp/admin.js', 'plugins/stamp/admin.css', 'plugins/stamp/admin-label.js']);
  assert.doesNotMatch(head + body, /admin/);
  assert.match(head, /<link rel="stylesheet" href="\/plugins\/stamp\/client.css">/);
  assert.match(head, /"note":"default-note"/); // options JSON for client code
  assert.match(body, /<script type="module" src="\/plugins\/stamp\/client.js"><\/script>/);
});

test('clientAssets exposes named services under the reserved $services key', async () => {
  const plugins = await loadPlugins(fixtureRoot, { plugins: ['stamp'] });
  const { head } = clientAssets(plugins, { backend: 'https://api.x.test' });
  assert.match(head, /"\$services":\{"backend":"https:\/\/api\.x\.test"\}/);
  assert.doesNotMatch(clientAssets(plugins).head, /\$services/);     // no services → no key
  assert.doesNotMatch(clientAssets(plugins, {}).head, /\$services/); // empty map too
});

// A template may carry an inline script that writes a document of its own (a
// print view, an iframe's srcdoc) and so holds the text "</body>" long before
// the page ends. The plugin scripts used to go in front of the FIRST "</body>",
// which put them inside that script: a syntax error there, and no plugin
// script on the page.
test('plugin body assets go before the last </body>, not one inside an inline script', async () => {
  const root = path.join(fixtureRoot, '..', '..', '.tmp-body-inject');
  fs.rmSync(root, { recursive: true, force: true });
  fs.cpSync(fixtureRoot, root, { recursive: true });
  const base = path.join(root, 'themes', 'plain', 'templates', 'base.html');
  const inline = `<script>const printView = '<html><body><h1>Print</h1></body></html>';</script>`;
  fs.writeFileSync(base, fs.readFileSync(base, 'utf8').replace('<main>', `${inline}\n<main>`));

  const dist = path.join(root, 'dist');
  await build({ root, outDir: dist, quiet: true });
  const home = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');

  assert.ok(home.includes(inline), 'the inline script is exactly as the template wrote it');
  assert.equal(home.match(/<script type="module" src="\/plugins\/stamp\/client\.js[^"]*"><\/script>/g).length, 1, 'injected once');
  assert.match(home, /<script type="module" src="\/plugins\/stamp\/client\.js[^"]*"><\/script>\n<\/body>\n<\/html>\s*$/, 'and it sits before the closing </body> of the page');

  fs.rmSync(root, { recursive: true, force: true });
});

// HTML lets a document leave </body> out. Such a page has nowhere to put a
// plugin's module, so it gets none — and the build neither fails nor guesses.
// (Uppercase </BODY> is not recognised either; templates write it lowercase.)
test('a page without a </body> builds, with the plugin stylesheet but no plugin script', async (t) => {
  const root = path.join(fixtureRoot, '..', '..', '.tmp-body-inject');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.rmSync(root, { recursive: true, force: true });
  fs.cpSync(fixtureRoot, root, { recursive: true });
  const base = path.join(root, 'themes', 'plain', 'templates', 'base.html');
  const template = fs.readFileSync(base, 'utf8');
  assert.equal(template.split('</body>').length, 2, 'the fixture theme closes its body once');
  fs.writeFileSync(base, template.replace('</body>', ''));

  const dist = path.join(root, 'dist');
  await build({ root, outDir: dist, quiet: true });
  const home = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');

  assert.doesNotMatch(home, /<\/body>/);
  assert.doesNotMatch(home, /plugins\/stamp\/client\.js/, 'no module: there is no </body> to put it before');
  assert.match(home, /<link rel="stylesheet" href="\/plugins\/stamp\/client\.css[^"]*">/, 'the stylesheet still goes before </head>');
  assert.match(home, /<\/html>\s*$/);
});
