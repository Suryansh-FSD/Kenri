import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('next.config.ts enforces static export (ADR-0001)', () => {
  const cfg = fs.readFileSync('apps/web/next.config.ts', 'utf8');
  assert.match(cfg, /output:\s*["']export["']/);
});

test('layout.tsx enforces strict CSP with connect-src self', () => {
  const layout = fs.readFileSync('apps/web/src/app/layout.tsx', 'utf8');
  assert.match(layout, /Content-Security-Policy/);
  assert.match(layout, /connect-src 'self'/);
  assert.match(layout, /default-src 'self'/);
});

test('web portal fetches only same-origin assets and never posts form data', () => {
  const walk = (dir) => {
    let out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      out = out.concat(e.isDirectory() ? walk(p) : [p]);
    }
    return out;
  };
  for (const file of walk('apps/web/src')) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /(?:fetch\s*\(\s*|<script\b[^>]*src=)["'`]https?:\/\//i, file);
  }
  for (const checkerFile of [
    'apps/web/src/app/programs/detail/eligibility-check.tsx',
    'apps/web/src/app/life-event-screener.tsx',
  ]) {
    const page = fs.readFileSync(checkerFile, 'utf8');
    assert.match(page, /event.preventDefault\(\)/, checkerFile);
    assert.doesNotMatch(page, /indexedDB|localStorage|sessionStorage|sendBeacon/, checkerFile);
  }
});
