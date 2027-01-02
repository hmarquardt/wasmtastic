import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LABS = [
  'agentforge',
  'local-audit-desk',
  'pixel-foundry',
  'constraint-engine',
  'emergence-lab',
  'papersignal',
  'flow-foundry',
  'terrascope',
  'media-foundry',
];

test('portfolio UX standard: every experiment manifest ships plain-language outcomes and use cases', () => {
  for (const slug of LABS) {
    const manifest = JSON.parse(read(`experiments/${slug}/experiment.manifest.json`));
    assert.ok(typeof manifest.plainPurpose === 'string' && manifest.plainPurpose.length >= 24, `${slug} plainPurpose`);
    assert.ok(typeof manifest.whoItHelps === 'string' && manifest.whoItHelps.length >= 24, `${slug} whoItHelps`);
    assert.ok(typeof manifest.youWillLearn === 'string' && manifest.youWillLearn.length >= 24, `${slug} youWillLearn`);
    assert.ok(Array.isArray(manifest.useCases) && manifest.useCases.length >= 2 && manifest.useCases.length <= 4, `${slug} useCases`);
    for (const u of manifest.useCases) assert.ok(typeof u === 'string' && u.trim().length >= 12, `${slug} use case detail`);
    assert.equal(manifest.status, 'alpha');
    assert.ok(manifest.path === `/experiments/${slug}/`);
  }
});

test('portfolio UX standard: every experiment ships a dismissible guided onboarding panel and user guide', () => {
  for (const slug of LABS) {
    const html = read(`experiments/${slug}/index.html`);
    assert.match(html, /href="\/assets\/lib\/workbench-kit\/onboarding\.css"/, `${slug} loads shared onboarding CSS`);
    assert.ok(html.includes('data-wt-onboarding'), `${slug} onboarding root`);
    assert.ok(html.includes('data-onboarding-body'), `${slug} onboarding body hook`);
    assert.ok(html.includes('data-onboarding-toggle'), `${slug} dismiss/bypass toggle`);
    assert.ok(html.includes('data-walkthrough-start'), `${slug} Try it now action`);
    assert.ok(html.includes('data-walkthrough-result'), `${slug} result explanation slot`);
    assert.ok(html.includes('data-walkthrough-variant'), `${slug} Try something different action`);
    assert.ok(html.includes('data-walkthrough-variant-result'), `${slug} variant explanation slot`);
    for (const heading of [
      'What this does',
      'Why you might use it',
      'Try it now',
      'What just happened?',
      'Try something different',
      'Use your own data',
    ]) {
      assert.ok(html.includes(heading), `${slug} onboarding heading ${heading}`);
    }
    assert.ok(html.includes('id="user-guide"'), `${slug} Level 2 user guide anchor`);
    assert.ok(html.includes('User guide:'), `${slug} user guide summary`);
    assert.ok(html.includes('href="/guide/"') && html.includes('href="/docs/"') && html.includes('href="/reference/"'), `${slug} docs links`);
    assert.ok((html.match(/data-wt-context-help/g) || []).length >= 2, `${slug} contextual help blocks`);
    const app = read(`experiments/${slug}/app.js`);
    assert.ok(app.includes('setupOnboarding') && app.includes(`key: '${slug}'`), `${slug} wires onboarding controller`);
    assert.ok(app.includes('waitForCondition'), `${slug} guided walkthrough awaits local demo`);
  }
  const controller = read('packages/workbench-kit/src/onboarding.js');
  assert.ok(controller.includes('sessionStorage.setItem(storageKey') && controller.includes("aria-expanded"), 'onboarding collapses and reopens accessibly');
  assert.ok(controller.includes('setResult') && controller.includes("dataset.walkthroughState"), 'onboarding exposes result and completion state');
});

test('portfolio UX standard: homepage carries plain-language explanation, editorial narrative and outcome-oriented cards', () => {
  const html = read('site/index.html');
  const htmlLower = html.toLowerCase();
  for (const token of [
    'powerful software can run directly in your browser',
    'what is webassembly, in plain language?',
    'javascript',
    'webgpu',
    'optional ai',
    'not automatically faster',
    'research question',
    'flow foundry',
    'a tiny local demo: cellular automaton',
    'quick-pick',
    'prepare video &amp; audio locally',
    'local onnx',
    'arch-svg',
    '/guide/',
    '/vision/',
    '/docs/',
  ]) {
    assert.ok(htmlLower.includes(token), `homepage includes ${token}`);
  }
  assert.ok(html.indexOf('WASMTASTIC_CATALOG_SSR') > 0, 'homepage keeps SSR catalog placeholder');
  const app = read('site/app.js');
  assert.ok(app.includes('plainPurpose') && app.includes('whoItHelps') && app.includes('youWillLearn') && app.includes('useCases'), 'client catalog renders outcome fields');
  assert.ok(read('tools/build.mjs').includes('Who it is for') && read('tools/build.mjs').includes('What you will learn') && read('tools/build.mjs').includes('One-minute walkthrough'), 'SSR catalog renders outcome cards');
  const build = read('tools/build.mjs');
  assert.ok(build.includes('plainPurpose') && build.includes('#first-run') && build.includes('guide/index.html') && build.includes('reference/index.html'), 'build SSR + docs page wiring');
});

test('portfolio UX standard: three-level public documentation is website-discoverable and versioned alongside experiments', () => {
  const guide = read('site/guide/index.html');
  for (const token of ['What WebAssembly is', 'Local processing versus cloud processing', 'BYOK', 'How saved workflows and recipes work', 'Privacy boundaries', 'Complete your first experiment', 'How to interpret results honestly']) {
    assert.ok(guide.includes(token), `Getting Started covers ${token}`);
  }
  for (const slug of LABS) assert.ok(guide.includes(`/experiments/${slug}/`), `guide links ${slug}`);
  assert.ok(!/runtime execution never calls a model/i.test(read('site/vision/index.html')), 'vision distinguishes local ONNX inference from remote AI');
  const docs = read('site/docs/index.html');
  for (const level of ['LEVEL 1', 'LEVEL 2', 'LEVEL 3']) assert.ok(docs.includes(level));
  for (const slug of LABS) assert.ok(docs.includes(`/experiments/${slug}/#user-guide`) && docs.includes(`/experiments/${slug}/#first-run`), `docs hub links ${slug} guide + walkthrough`);
  assert.ok(docs.includes('/reference/') && docs.includes('/vision/') && docs.includes('/guide/'));
  const vision = read('site/vision/index.html');
  for (const token of ['research question', 'WebAssembly is a tool, not dogma', 'Flow Foundry', 'What would change our mind', 'Honest experimentation', 'nine public-alpha labs']) assert.ok(vision.includes(token), `vision covers ${token}`);
  assert.ok(vision.includes('three existing labs') && !vision.includes('four existing labs'), 'vision corrects flagship AP participation');
  const reference = read('site/reference/index.html');
  for (const token of ['DuckDB-Wasm', 'Z3', 'Photon', 'FFmpeg', 'ONNX', 'capability contracts', 'Content-Security-Policy', 'Reproducibility']) assert.ok(reference.includes(token), `reference covers ${token}`);
  assert.ok(reference.includes('/experiments/media-foundry/') || read('site/docs/index.html').includes('/experiments/media-foundry/'), 'docs link Media Foundry');
  for (const rel of ['site/guide/index.html', 'site/docs/index.html', 'site/vision/index.html', 'site/reference/index.html']) {
    const html = read(rel);
    assert.ok(html.includes('rel="icon"') && html.includes('data:image/svg+xml,'), `${rel} inline favicon`);
    assert.ok(html.includes('rel="canonical"') && html.includes('og:image') && html.includes('twitter:card'), `${rel} metadata`);
    assert.ok(html.includes('name="robots" content="noindex, nofollow"'), `${rel} preview noindex (production build strips it)`);
    assert.ok(html.includes('Preview environment &middot; noindex &middot; Zero analytics'), `${rel} preview footer build hook`);
    assert.ok((html.match(/<h1\b/g) || []).length === 1, `${rel} single h1`);
  }
});

test('portfolio UX standard: permanent standard is recorded in AGENTS.md and enforced by registry/build', () => {
  const agents = read('AGENTS.md');
  for (const token of [
    'Permanent UX, Onboarding & Documentation Standard',
    'An experiment is **not complete**',
    'What this does',
    'Try something different',
    'Use your own data',
    'Three-level documentation architecture',
    'data-wt-onboarding',
    'portfolio-ux.test.mjs',
  ]) {
    assert.ok(agents.includes(token), `AGENTS standard includes ${token}`);
  }
  const registry = read('tools/build-registry.mjs');
  for (const field of ['plainPurpose', 'whoItHelps', 'youWillLearn', 'useCases']) assert.ok(registry.includes(field), `registry validation requires ${field}`);
  const workflowKit = read('packages/workbench-kit/src/index.js');
  assert.ok(workflowKit.includes("from './onboarding.js'"));
});
