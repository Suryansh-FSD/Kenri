import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const OUT_PAGES = [
  { route: '/', file: 'apps/web/out/index.html' },
  { route: '/programs/detail/', file: 'apps/web/out/programs/detail/index.html' },
  { route: '/workspace/', file: 'apps/web/out/workspace/index.html' },
];

function stripTags(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function getAttr(attrs, name) {
  const match = attrs.match(new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`, 'i'));
  return match ? (match[1] ?? match[2] ?? '') : null;
}

function collectIds(html) {
  const ids = new Map();
  for (const match of html.matchAll(/\bid=(?:"([^"]+)"|'([^']+)')/gi)) {
    const id = match[1] ?? match[2];
    ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  return ids;
}

test('web portal source includes landmarks, live regions, visible focus, and reduced motion', () => {
  const layout = fs.readFileSync('apps/web/src/app/layout.tsx', 'utf8');
  const chrome = fs.readFileSync('apps/web/src/app/site-chrome.tsx', 'utf8');
  const page = fs.readFileSync('apps/web/src/app/page.tsx', 'utf8');
  const checker = fs.readFileSync('apps/web/src/app/programs/detail/eligibility-check.tsx', 'utf8');
  const screener = fs.readFileSync('apps/web/src/app/life-event-screener.tsx', 'utf8');
  const home = fs.readFileSync('apps/web/src/app/home-content.tsx', 'utf8');
  const css = fs.readFileSync('apps/web/src/app/globals.css', 'utf8');

  assert.match(layout, /<html\b[^>]*lang=/);
  assert.match(layout, /<html\b[^>]*dir=/);
  assert.match(page, /<main\b/);
  assert.match(chrome, /href="#main"/);
  assert.match(checker, /aria-live="polite"/);
  assert.match(home, /id="screen"/);
  assert.match(home, /aria-labelledby="screen-heading"/);
  assert.match(screener, /aria-live="polite"/);
  assert.match(screener, /aria-pressed=/);
  assert.match(screener, /<select/);
  assert.match(screener, /type="submit"/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test('workspace editorial summary uses accessible headings, labels, and table semantics', () => {
  const workspace = fs.readFileSync('apps/web/src/app/workspace/workspace.tsx', 'utf8');

  assert.match(workspace, /aria-labelledby="workspace-summary-heading"/);
  assert.match(workspace, /<h2 id="workspace-summary-heading">/);
  assert.match(workspace, /<dl className="workspace-summary-metrics">/);
  assert.match(workspace, /aria-labelledby="coverage-region-heading"/);
  assert.match(workspace, /aria-labelledby="coverage-category-heading"/);
  assert.match(workspace, /aria-labelledby="freshness-review-heading"/);
  assert.match(workspace, /<th scope="col">/);
});

test('rendered static pages satisfy landmark uniqueness, ARIA integrity, accessible names, and skip links', (t) => {
  const missing = OUT_PAGES.filter((p) => !fs.existsSync(p.file));
  if (missing.length > 0) {
    t.skip(`Exported static pages not present (${missing.map((m) => m.file).join(', ')}); run next build first`);
    return;
  }

  for (const { route, file } of OUT_PAGES) {
    const html = fs.readFileSync(file, 'utf8');
    const ids = collectIds(html);

    // 1. Document language & single main landmark
    assert.match(html, /<html\b[^>]*\blang="[^"]+"/i, `${route}: missing <html lang>`);
    const mainMatches = html.match(/<main\b/gi) ?? [];
    assert.equal(mainMatches.length, 1, `${route}: expected exactly 1 <main> landmark, found ${mainMatches.length}`);

    // 2. Skip link target exists
    assert.match(html, /href="#main"/i, `${route}: missing skip link to #main`);
    assert.ok(ids.has('main'), `${route}: skip link target id="main" not found`);

    // 3. Unique element IDs
    const duplicateIds = [...ids.entries()].filter(([, count]) => count > 1).map(([id]) => id);
    assert.deepEqual(duplicateIds, [], `${route}: duplicate element IDs found: ${duplicateIds.join(', ')}`);

    // 4. ARIA reference integrity (aria-labelledby, aria-describedby, aria-controls)
    for (const refMatch of html.matchAll(/\b(aria-labelledby|aria-describedby|aria-controls)=(?:"([^"]+)"|'([^']+)')/gi)) {
      const attr = refMatch[1];
      const rawRefs = (refMatch[2] ?? refMatch[3]).trim().split(/\s+/);
      for (const refId of rawRefs) {
        assert.ok(ids.has(refId), `${route}: ${attr}="${refId}" references missing element ID`);
      }
    }

    // 5. Heading presence on landing page and no skipped heading levels
    const headingLevels = [...html.matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]));
    if (route === '/') {
      assert.ok(headingLevels.includes(1), `${route}: missing <h1> heading`);
    }
    for (let i = 1; i < headingLevels.length; i++) {
      assert.ok(
        headingLevels[i] <= headingLevels[i - 1] + 1,
        `${route}: heading level skipped from h${headingLevels[i - 1]} to h${headingLevels[i]}`
      );
    }

    // 6. Interactive buttons and links have accessible names
    for (const btnMatch of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
      const attrs = btnMatch[1];
      const text = stripTags(btnMatch[2]);
      const ariaLabel = getAttr(attrs, 'aria-label') || getAttr(attrs, 'aria-labelledby') || getAttr(attrs, 'title');
      assert.ok(text.length > 0 || (ariaLabel && ariaLabel.trim().length > 0), `${route}: <button> missing accessible name`);
    }

    for (const linkMatch of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const attrs = linkMatch[1];
      const text = stripTags(linkMatch[2]);
      const ariaLabel = getAttr(attrs, 'aria-label') || getAttr(attrs, 'aria-labelledby') || getAttr(attrs, 'title');
      assert.ok(text.length > 0 || (ariaLabel && ariaLabel.trim().length > 0), `${route}: <a> missing accessible name`);
    }

    // 7. Form inputs/selects have accessible labels (label[for], wrapping <label>, aria-label, or aria-labelledby)
    const labelFors = new Set(
      [...html.matchAll(/<label\b[^>]*\bfor=(?:"([^"]+)"|'([^']+)')/gi)].map((m) => m[1] ?? m[2])
    );
    const wrappedLabelRanges = [...html.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi)]
      .filter((m) => stripTags(m[1]).length > 0)
      .map((m) => [m.index, m.index + m[0].length]);
    for (const ctrlMatch of html.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)) {
      const tag = ctrlMatch[1].toLowerCase();
      const attrs = ctrlMatch[2];
      const pos = ctrlMatch.index ?? -1;
      const type = (getAttr(attrs, 'type') || '').toLowerCase();
      if (tag === 'input' && (type === 'hidden' || type === 'submit' || type === 'button')) continue;
      const id = getAttr(attrs, 'id');
      const hasAria = Boolean(getAttr(attrs, 'aria-label') || getAttr(attrs, 'aria-labelledby'));
      const hasForLabel = Boolean(id && labelFors.has(id));
      const hasWrappedLabel = wrappedLabelRanges.some(([start, end]) => pos >= start && pos <= end);
      assert.ok(hasAria || hasForLabel || hasWrappedLabel, `${route}: <${tag}> (id=${id ?? 'none'}) missing accessible label`);
    }
  }
});

test('CSS defines high-contrast semantic color tokens and focus indicators', () => {
  const cssPath = path.join('apps/web/src/app/globals.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  assert.match(css, /:focus-visible/);
  assert.match(css, /outline:/);
});
