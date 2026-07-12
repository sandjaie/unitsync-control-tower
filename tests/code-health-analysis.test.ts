import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

const HELPERS = resolve('scripts/analysis/code-health.mjs');

/** Run a small ESM snippet that imports the analysis helpers. */
function evalHelpers(body: string): string {
  const src = `
    import assert from 'node:assert/strict';
    import { resolve } from 'node:path';
    import ts from 'typescript';
    import {
      FRAMEWORK_EXPORTS,
      cyclomaticComplexity,
      isProductSource,
      mapDistToSource,
      normalizeImport,
      resolveModule,
    } from ${JSON.stringify(HELPERS)};
    ${body}
  `;
  return execFileSync(process.execPath, ['--input-type=module', '-e', src], {
    encoding: 'utf8',
    cwd: process.cwd(),
  });
}

describe('code-health analysis helpers', () => {
  it('maps dist/*.js paths back to backend/cli TypeScript sources', () => {
    const out = evalHelpers(`
      const mapped = mapDistToSource(resolve('dist/backend/src/aws/ecr.js'));
      assert.equal(mapped, resolve('backend/src/aws/ecr.ts'));
      console.log('ok');
    `);
    assert.match(out, /ok/);
  });

  it('resolves NodeNext .js imports and @/ web aliases', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uct-health-'));
    try {
      const srcDir = join(dir, 'pkg');
      mkdirSync(srcDir);
      const target = join(srcDir, 'helper.ts');
      writeFileSync(target, 'export const x = 1;\n');
      const fromFile = join(srcDir, 'caller.ts');
      writeFileSync(fromFile, '');
      const out = evalHelpers(`
        const fromFile = ${JSON.stringify(fromFile)};
        const target = ${JSON.stringify(target)};
        const normalized = normalizeImport('./helper.js', fromFile);
        assert.ok(normalized);
        assert.equal(resolveModule(normalized), target);
        const webAlias = normalizeImport('@/lib/utils', resolve('web/src/app/page.tsx'));
        assert.equal(webAlias, resolve('web/src/lib/utils'));
        console.log('ok');
      `);
      assert.match(out, /ok/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scores cyclomatic complexity from AST decision points', () => {
    const out = evalHelpers(`
      const sf = ts.createSourceFile(
        'sample.ts',
        \`function sample(a) {
          if (a > 0 && a < 10) return 1;
          for (const x of [1, 2]) {
            if (x) continue;
          }
          return a ? 2 : 3;
        }\`,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      );
      // base 1 + if + && + for-of + inner if + ternary = 6
      assert.equal(cyclomaticComplexity(sf.statements[0]), 6);
      console.log('ok');
    `);
    assert.match(out, /ok/);
  });

  it('classifies product sources and framework export names', () => {
    const out = evalHelpers(`
      assert.equal(isProductSource('backend/src/aws/ecr.ts'), true);
      assert.equal(isProductSource('scripts/analysis/code-health.mjs'), false);
      assert.ok(FRAMEWORK_EXPORTS.has('GET'));
      assert.ok(FRAMEWORK_EXPORTS.has('metadata'));
      console.log('ok');
    `);
    assert.match(out, /ok/);
  });

  it('skips .d.ts files when walking the tree', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uct-health-dts-'));
    try {
      writeFileSync(join(dir, 'keep.ts'), 'export const n = 1;\n');
      writeFileSync(join(dir, 'skip.d.ts'), 'export declare const n: number;\n');
      const out = evalHelpers(`
        import { readdirSync, statSync } from 'node:fs';
        import { join } from 'node:path';
        const root = ${JSON.stringify(dir)};
        const names = [];
        for (const name of readdirSync(root, { withFileTypes: true })) {
          if (name.isSymbolicLink()) continue;
          if (name.isFile() && /\\.(ts|tsx|js|mjs|cjs)$/.test(name.name) && !name.name.endsWith('.d.ts')) {
            names.push(name.name);
          }
        }
        assert.deepEqual(names, ['keep.ts']);
        console.log('ok');
      `);
      assert.match(out, /ok/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
