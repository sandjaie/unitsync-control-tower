#!/usr/bin/env node
/**
 * File: scripts/analysis/code-health.mjs
 * Purpose: AST/semantic code-health scan (dead exports, unused files, complexity, deps).
 * Consumers: docs/reports/code-health-analysis.html (generated); npm run via node
 * Feature: repository code-health analysis report
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = join(ROOT, 'docs/reports/code-health-analysis.html');
const GENERATED_AT = new Date().toISOString();

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  '.git',
  'coverage',
  '.turbo',
]);

const ENTRY_HINTS = [
  'cli/src/index.ts',
  'backend/src/control-tower.ts',
  'web/src/app/layout.tsx',
  'web/src/app/page.tsx',
];

/** @typedef {{ path: string; abs: string; area: string; lines: number; text: string }} SourceFileInfo */
/** @typedef {{ file: string; name: string; kind: string; line: number; exported: boolean; complexity: number; loc: number; nestDepth: number; params: number }} SymbolInfo */
/** @typedef {{ file: string; name: string; kind: string; line: number; reason: string; severity: string }} Finding */
/** @typedef {{ file: string; name: string; line: number; complexity: number; loc: number; nestDepth: number; params: number; score: number }} ComplexityHit */

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) walk(abs, acc);
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) acc.push(abs);
  }
  return acc;
}

function areaOf(rel) {
  if (rel.startsWith('backend/')) return 'backend';
  if (rel.startsWith('cli/')) return 'cli';
  if (rel.startsWith('web/')) return 'web';
  if (rel.startsWith('tests/')) return 'tests';
  if (rel.startsWith('scripts/')) return 'scripts';
  return 'other';
}

function normalizeImport(spec, fromFile) {
  if (!spec) return null;
  if (spec.startsWith('@/')) {
    return resolve(ROOT, 'web/src', spec.slice(2));
  }
  if (spec.startsWith('.') || spec.startsWith('/')) {
    return resolve(dirname(fromFile), spec);
  }
  return null; // package import
}

function mapDistToSource(absPath) {
  const rel = relative(ROOT, absPath).split(sep).join('/');
  const m = rel.match(/^dist\/((?:backend|cli)\/src\/.+)\.(js|d\.ts|js\.map)$/);
  if (!m) return absPath;
  const stem = m[1];
  for (const ext of ['.ts', '.tsx']) {
    const candidate = resolve(ROOT, `${stem}${ext}`);
    if (existsSync(candidate)) return candidate;
  }
  return absPath;
}

function resolveModule(baseNoExt) {
  const candidates = [
    baseNoExt,
    `${baseNoExt}.ts`,
    `${baseNoExt}.tsx`,
    `${baseNoExt}.js`,
    `${baseNoExt}.mjs`,
    `${baseNoExt}.d.ts`,
    join(baseNoExt, 'index.ts'),
    join(baseNoExt, 'index.tsx'),
    join(baseNoExt, 'index.js'),
  ];
  // strip trailing .js/.jsx from NodeNext imports
  if (/\.(js|jsx|mjs|cjs)$/.test(baseNoExt)) {
    const stripped = baseNoExt.replace(/\.(js|jsx|mjs|cjs)$/, '');
    candidates.push(
      stripped,
      `${stripped}.ts`,
      `${stripped}.tsx`,
      `${stripped}.js`,
      join(stripped, 'index.ts'),
      join(stripped, 'index.tsx'),
    );
  }
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile()) return mapDistToSource(c);
  }
  // web imports compiled backend via ../../../dist/... — map even if only .d.ts exists
  if (baseNoExt.includes(`${sep}dist${sep}`)) {
    const stripped = baseNoExt.replace(/\.(js|jsx|mjs|cjs)$/, '');
    const mapped = mapDistToSource(`${stripped}.js`);
    if (mapped !== `${stripped}.js` && existsSync(mapped)) return mapped;
    // try direct source remap from path string
    const rel = relative(ROOT, stripped).split(sep).join('/');
    const dm = rel.match(/^dist\/((?:backend|cli)\/src\/.+)$/);
    if (dm) {
      for (const ext of ['.ts', '.tsx']) {
        const candidate = resolve(ROOT, `${dm[1]}${ext}`);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

const FRAMEWORK_EXPORTS = new Set([
  'default',
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'runtime',
  'dynamic',
  'revalidate',
  'fetchCache',
  'preferredRegion',
  'maxDuration',
  'metadata',
  'generateMetadata',
  'generateStaticParams',
  'viewport',
  'generateViewport',
]);

const TOOLING_FILE_RE =
  /(^|\/)(eslint\.config\..+|next\.config\..+|postcss\.config\..+|tailwind\.config\..+|next-env\.d\.ts)$/;

function isProductSource(rel) {
  return (
    rel.startsWith('backend/src/') ||
    rel.startsWith('cli/src/') ||
    rel.startsWith('web/src/')
  );
}

function lineOf(sf, pos) {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function cyclomaticComplexity(node) {
  let score = 1;
  const visit = (n) => {
    switch (n.kind) {
      case ts.SyntaxKind.IfStatement:
      case ts.SyntaxKind.ForStatement:
      case ts.SyntaxKind.ForInStatement:
      case ts.SyntaxKind.ForOfStatement:
      case ts.SyntaxKind.WhileStatement:
      case ts.SyntaxKind.DoStatement:
      case ts.SyntaxKind.CaseClause:
      case ts.SyntaxKind.CatchClause:
      case ts.SyntaxKind.ConditionalExpression:
        score += 1;
        break;
      case ts.SyntaxKind.BinaryExpression: {
        const op = /** @type {ts.BinaryExpression} */ (n).operatorToken.kind;
        if (
          op === ts.SyntaxKind.AmpersandAmpersandToken ||
          op === ts.SyntaxKind.BarBarToken ||
          op === ts.SyntaxKind.QuestionQuestionToken
        ) {
          score += 1;
        }
        break;
      }
      default:
        break;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return score;
}

function maxNestDepth(node) {
  let max = 0;
  const visit = (n, depth) => {
    let next = depth;
    if (
      ts.isBlock(n) ||
      ts.isIfStatement(n) ||
      ts.isForStatement(n) ||
      ts.isForInStatement(n) ||
      ts.isForOfStatement(n) ||
      ts.isWhileStatement(n) ||
      ts.isDoStatement(n) ||
      ts.isTryStatement(n) ||
      ts.isSwitchStatement(n) ||
      ts.isFunctionLike(n)
    ) {
      next = depth + 1;
      max = Math.max(max, next);
    }
    ts.forEachChild(n, (c) => visit(c, next));
  };
  visit(node, 0);
  return max;
}

function fnName(node, sf) {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
    return node.name?.getText(sf) ?? '<anonymous>';
  }
  if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) && parent.name) {
      return parent.name.getText(sf);
    }
    if (ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) {
      return parent.name.getText(sf);
    }
    if (ts.isBinaryExpression(parent) && ts.isIdentifier(parent.left)) {
      return parent.left.getText(sf);
    }
    return '<anonymous>';
  }
  if (ts.isClassDeclaration(node)) {
    return node.name?.getText(sf) ?? '<anonymous-class>';
  }
  return '<unknown>';
}

function isExported(node) {
  return (
    (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0 ||
    (node.parent &&
      ts.isExportAssignment(node.parent) &&
      node.parent.expression === node)
  );
}

function collectExportsAndFns(sf, rel) {
  /** @type {SymbolInfo[]} */
  const symbols = [];
  /** @type {ComplexityHit[]} */
  const complexity = [];
  /** @type {string[]} */
  const exportedNames = [];
  /** @type {Map<string, {file:string,line:number,kind:string}>} */
  const exportMap = new Map();

  const recordExport = (name, kind, line) => {
    exportedNames.push(name);
    exportMap.set(name, { file: rel, line, kind });
  };

  const analyzeFn = (node, exported) => {
    const name = fnName(node, sf);
    const complexityScore = cyclomaticComplexity(node);
    const start = lineOf(sf, node.getStart(sf));
    const end = lineOf(sf, node.end);
    const loc = end - start + 1;
    const nestDepth = maxNestDepth(node);
    const params = ts.isFunctionLike(node) ? node.parameters.length : 0;
    const kind = ts.isClassDeclaration(node)
      ? 'class'
      : ts.isMethodDeclaration(node)
        ? 'method'
        : ts.isArrowFunction(node)
          ? 'arrow'
          : 'function';
    symbols.push({
      file: rel,
      name,
      kind,
      line: start,
      exported,
      complexity: complexityScore,
      loc,
      nestDepth,
      params,
    });
    const score =
      complexityScore * 2 + Math.floor(loc / 20) + nestDepth + Math.max(0, params - 4);
    if (complexityScore >= 10 || loc >= 80 || nestDepth >= 8 || score >= 20) {
      complexity.push({
        file: rel,
        name,
        line: start,
        complexity: complexityScore,
        loc,
        nestDepth,
        params,
        score,
      });
    }
  };

  const visit = (node) => {
    // export declarations
    if (ts.isExportDeclaration(node)) {
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          recordExport(el.name.getText(sf), 're-export', lineOf(sf, el.getStart(sf)));
        }
      } else if (!node.exportClause && node.moduleSpecifier) {
        recordExport('*', 'star-re-export', lineOf(sf, node.getStart(sf)));
      }
    }
    if (ts.isExportAssignment(node)) {
      recordExport('default', 'default-export', lineOf(sf, node.getStart(sf)));
    }

    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isVariableStatement(node)) &&
      isExported(node)
    ) {
      if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          const name = decl.name.getText(sf);
          recordExport(name, 'variable', lineOf(sf, decl.getStart(sf)));
          if (decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
            analyzeFn(decl.initializer, true);
          }
        }
      } else if (node.name) {
        const kind = ts.isFunctionDeclaration(node)
          ? 'function'
          : ts.isClassDeclaration(node)
            ? 'class'
            : ts.isInterfaceDeclaration(node)
              ? 'interface'
              : ts.isTypeAliasDeclaration(node)
                ? 'type'
                : 'enum';
        recordExport(node.name.getText(sf), kind, lineOf(sf, node.name.getStart(sf)));
        if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
          analyzeFn(node, true);
        }
      }
    } else if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      analyzeFn(node, false);
    } else if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      // non-export locals handled when parent is not export; still measure complexity
      if (
        !node.parent ||
        !ts.isVariableDeclarationList(node.parent) ||
        !node.parent.parent ||
        !ts.isVariableStatement(node.parent.parent) ||
        !isExported(node.parent.parent)
      ) {
        analyzeFn(node.initializer, false);
      }
    }

    if (ts.isClassDeclaration(node)) {
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member) || ts.isConstructorDeclaration(member)) {
          analyzeFn(member, isExported(node));
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return { symbols, complexity, exportedNames, exportMap };
}

function collectImports(sf, absFile) {
  /** @type {{spec:string; names:string[]; line:number; resolved:string|null}[]} */
  const imports = [];
  /** @type {Set<string>} */
  const localRefs = new Set();

  const visitRefs = (node) => {
    if (ts.isIdentifier(node)) {
      localRefs.add(node.getText(sf));
    }
    ts.forEachChild(node, visitRefs);
  };

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      const names = [];
      const clause = stmt.importClause;
      if (clause?.name) names.push(clause.name.getText(sf));
      if (clause?.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          names.push(clause.namedBindings.name.getText(sf));
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            names.push((el.propertyName ?? el.name).getText(sf));
          }
        }
      }
      const normalized = normalizeImport(spec, absFile);
      const resolved = normalized ? resolveModule(normalized) : null;
      imports.push({
        spec,
        names,
        line: lineOf(sf, stmt.getStart(sf)),
        resolved,
      });
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      const names = [];
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          names.push((el.propertyName ?? el.name).getText(sf));
        }
      } else {
        names.push('*');
      }
      const normalized = normalizeImport(spec, absFile);
      const resolved = normalized ? resolveModule(normalized) : null;
      imports.push({
        spec,
        names,
        line: lineOf(sf, stmt.getStart(sf)),
        resolved,
      });
    }
  }

  // also catch dynamic import('...') and require()
  const visitDyn = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const spec = node.arguments[0].text;
      const normalized = normalizeImport(spec, absFile);
      imports.push({
        spec,
        names: ['*'],
        line: lineOf(sf, node.getStart(sf)),
        resolved: normalized ? resolveModule(normalized) : null,
      });
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const spec = node.arguments[0].text;
      const normalized = normalizeImport(spec, absFile);
      imports.push({
        spec,
        names: ['*'],
        line: lineOf(sf, node.getStart(sf)),
        resolved: normalized ? resolveModule(normalized) : null,
      });
    }
    ts.forEachChild(node, visitDyn);
  };
  visitDyn(sf);
  visitRefs(sf);

  return { imports, localRefs };
}

function fingerprintBody(node, sf) {
  const text = node.getText(sf).replace(/\s+/g, ' ').trim();
  if (text.length < 80) return null;
  return createHash('sha1').update(text).digest('hex').slice(0, 12);
}

function parseConsumersHeader(text) {
  const m = text.match(/^[\s\S]*?\* Consumers:\s*(.+)$/m);
  if (!m) return null;
  return m[1].trim();
}

function escapeHtml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function severityClass(sev) {
  return {
    high: 'sev-high',
    medium: 'sev-medium',
    low: 'sev-low',
    info: 'sev-info',
  }[sev] ?? 'sev-info';
}

function main() {
  const allAbs = walk(ROOT).filter((p) => {
    const rel = relative(ROOT, p);
    // keep analysis script itself out of dead-code conclusions for product code
    return !rel.startsWith('docs/');
  });

  /** @type {SourceFileInfo[]} */
  const sources = [];
  for (const abs of allAbs) {
    const rel = relative(ROOT, abs).split(sep).join('/');
    const text = readFileSync(abs, 'utf8');
    sources.push({
      path: rel,
      abs,
      area: areaOf(rel),
      lines: text.split(/\r?\n/).length,
      text,
    });
  }

  /** @type {Map<string, SourceFileInfo>} */
  const byAbs = new Map(sources.map((s) => [s.abs, s]));
  /** @type {Map<string, Set<string>>} importedBy: targetAbs -> set of importer rel */
  const importedBy = new Map();
  /** @type {Map<string, Set<string>>} usedExports: targetAbs -> set of imported symbol names (incl *) */
  const usedExports = new Map();
  /** @type {Map<string, Set<string>>} fileExports: abs -> export names */
  const fileExports = new Map();
  /** @type {Map<string, Map<string, {line:number,kind:string}>>} */
  const exportDetails = new Map();
  /** @type {ComplexityHit[]} */
  const complexityHits = [];
  /** @type {Map<string, {file:string,name:string,line:number}[]>} */
  const bodyDupes = new Map();
  /** @type {Finding[]} */
  const findings = [];
  /** @type {{file:string; lines:number; area:string}[]} */
  const largeFiles = [];
  /** @type {{file:string; header:string|null; importers:string[]}[]} */
  const consumerMismatches = [];

  const packageImportCounts = new Map();

  for (const src of sources) {
    const sf = ts.createSourceFile(
      src.abs,
      src.text,
      ts.ScriptTarget.Latest,
      true,
      src.path.endsWith('.tsx')
        ? ts.ScriptKind.TSX
        : src.path.endsWith('.ts')
          ? ts.ScriptKind.TS
          : ts.ScriptKind.JS,
    );

    const { complexity, exportMap } = collectExportsAndFns(sf, src.path);
    complexityHits.push(...complexity);
    fileExports.set(src.abs, new Set(exportMap.keys()));
    exportDetails.set(src.abs, exportMap);

    // duplication fingerprints for top-level functions
    const visitFp = (node) => {
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isFunctionExpression(node) ||
          ts.isArrowFunction(node)) &&
        node.body
      ) {
        const fp = fingerprintBody(node, sf);
        if (fp) {
          const list = bodyDupes.get(fp) ?? [];
          list.push({
            file: src.path,
            name: fnName(node, sf),
            line: lineOf(sf, node.getStart(sf)),
          });
          bodyDupes.set(fp, list);
        }
      }
      ts.forEachChild(node, visitFp);
    };
    visitFp(sf);

    const { imports } = collectImports(sf, src.abs);
    for (const imp of imports) {
      if (!imp.spec.startsWith('.') && !imp.spec.startsWith('@/')) {
        const pkg = imp.spec.startsWith('@')
          ? imp.spec.split('/').slice(0, 2).join('/')
          : imp.spec.split('/')[0];
        packageImportCounts.set(pkg, (packageImportCounts.get(pkg) ?? 0) + 1);
      }
      if (!imp.resolved) continue;
      if (!importedBy.has(imp.resolved)) importedBy.set(imp.resolved, new Set());
      importedBy.get(imp.resolved).add(src.path);
      if (!usedExports.has(imp.resolved)) usedExports.set(imp.resolved, new Set());
      for (const n of imp.names) usedExports.get(imp.resolved).add(n);
    }

    if (src.lines >= 400) {
      largeFiles.push({ file: src.path, lines: src.lines, area: src.area });
    }
  }

  // Entry points are always "used"
  for (const hint of ENTRY_HINTS) {
    const abs = resolve(ROOT, hint);
    if (existsSync(abs)) {
      if (!importedBy.has(abs)) importedBy.set(abs, new Set(['<entry>']));
    }
  }
  // Next.js app router pages/layouts/routes are framework entries
  for (const src of sources) {
    if (
      /^web\/src\/app\/.*\/(page|layout|route|loading|error|not-found|template)\.tsx?$/.test(
        src.path,
      ) ||
      /^web\/src\/app\/(page|layout|route)\.tsx?$/.test(src.path)
    ) {
      if (!importedBy.has(src.abs)) importedBy.set(src.abs, new Set(['<next-entry>']));
    }
  }
  // CLI command modules may be dynamically/static imported from index — still mark tests as consumers
  for (const src of sources) {
    if (src.path.startsWith('tests/') && src.path.endsWith('.test.ts')) {
      if (!importedBy.has(src.abs)) importedBy.set(src.abs, new Set(['<test-runner>']));
    }
  }

  // Count external textual references for export confidence (same-file-only vs truly unused)
  /** @type {Map<string, number>} */
  const externalNameHits = new Map();

  // Unused / weakly-used files
  /** @type {Finding[]} */
  const unusedFiles = [];
  for (const src of sources) {
    if (src.area === 'scripts' || src.area === 'other') continue;
    if (TOOLING_FILE_RE.test(src.path)) continue;
    if (src.path.includes('components/ui/')) continue; // shadcn primitives often reserved
    if (src.path.startsWith('tests/fixtures/')) continue; // loaded dynamically / by path
    if (/^web\/src\/app\/.*\/(page|layout|route|loading|error|not-found|template)\.tsx?$/.test(src.path))
      continue;
    if (/^web\/src\/app\/(page|layout|route)\.tsx?$/.test(src.path)) continue;
    const importers = importedBy.get(src.abs);
    if (!importers || importers.size === 0) {
      if (src.path === 'cli/src/index.ts') continue;
      unusedFiles.push({
        file: src.path,
        name: '(module)',
        kind: 'file',
        line: 1,
        reason: 'No static importers found (possible dead module or dynamic-only entry).',
        severity: src.area === 'tests' ? 'low' : 'medium',
      });
    }
  }

  // Unused / over-exported symbols
  /** @type {Finding[]} */
  const unusedExports = [];
  /** @type {Finding[]} */
  const overExports = [];
  for (const src of sources) {
    if (src.area === 'tests' || src.area === 'scripts') continue;
    if (!isProductSource(src.path)) continue;
    const exports = exportDetails.get(src.abs);
    if (!exports || exports.size === 0) continue;
    const used = usedExports.get(src.abs) ?? new Set();
    const importers = importedBy.get(src.abs) ?? new Set();
    // Framework route modules: their exports are contracts, not library API
    if (
      /^web\/src\/app\/.*\/(page|layout|route|loading|error|not-found|template)\.tsx?$/.test(src.path) ||
      /^web\/src\/app\/(page|layout|route)\.tsx?$/.test(src.path)
    ) {
      continue;
    }
    // If file itself is unused, skip per-export noise (already reported)
    if (importers.size === 0) continue;
    // star import counts as using everything
    if (used.has('*')) continue;
    for (const [name, meta] of exports) {
      if (name === '*' || FRAMEWORK_EXPORTS.has(name)) continue;
      if (used.has(name)) continue;

      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      let externalHits = 0;
      let internalHits = 0;
      for (const other of sources) {
        const hits = other.text.match(new RegExp(`\\b${escaped}\\b`, 'g'))?.length ?? 0;
        if (other.abs === src.abs) internalHits = hits;
        else if (hits > 0) externalHits += hits;
      }
      externalNameHits.set(`${src.path}::${name}`, externalHits);

      const isType = meta.kind === 'type' || meta.kind === 'interface';
      const isShadcnKit = src.path.includes('web/src/components/ui/');

      // Same-module use (or shadcn kit) → over-export, even if comments elsewhere mention the name
      if (internalHits > 1 || isShadcnKit) {
        overExports.push({
          file: src.path,
          name,
          kind: meta.kind,
          line: meta.line,
          reason: isShadcnKit
            ? 'shadcn/ui kit export unused by app code today — keep unless deliberately thinning the kit.'
            : 'Exported but only referenced inside its defining module — candidate to un-export (keep local).',
          severity: isShadcnKit ? 'info' : isType ? 'low' : 'medium',
        });
        continue;
      }

      if (externalHits === 0) {
        unusedExports.push({
          file: src.path,
          name,
          kind: meta.kind,
          line: meta.line,
          reason: `No importers and no external textual references across ${sources.length} files.`,
          severity: isType ? 'low' : 'high',
        });
      } else {
        unusedExports.push({
          file: src.path,
          name,
          kind: meta.kind,
          line: meta.line,
          reason: `Not in static import lists of ${importers.size} importer(s); ${externalHits} external text hit(s) — verify dynamic/dist usage.`,
          severity: 'low',
        });
      }
    }
  }

  // Duplicate bodies
  /** @type {{fingerprint:string; occurrences:{file:string;name:string;line:number}[]}[]} */
  const duplicates = [];
  for (const [fp, occ] of bodyDupes) {
    if (occ.length < 2) continue;
    // ignore identical names across test/prod mirrors only if same file
    const uniqueFiles = new Set(occ.map((o) => o.file));
    if (uniqueFiles.size < 2) continue;
    duplicates.push({ fingerprint: fp, occurrences: occ });
  }

  // Consumers header mismatches for backend/cli
  for (const src of sources) {
    if (!(src.path.startsWith('backend/src/') || src.path.startsWith('cli/src/'))) continue;
    const header = parseConsumersHeader(src.text);
    const importers = [...(importedBy.get(src.abs) ?? [])].filter(
      (i) =>
        i !== '<entry>' &&
        i !== '<next-entry>' &&
        i !== '<test-runner>' &&
        !i.startsWith('tests/'),
    );
    if (header === null) continue;
    if (header.includes('(many)')) continue;
    const claimed = [...header.matchAll(/[\w./-]+\.(?:ts|tsx)/g)].map((m) => m[0]);
    if (claimed.length === 0 && importers.length === 0) continue;
    const stem = (p) => p.replace(/\.(tsx?|jsx?)$/, '');
    const claimedStems = new Set(claimed.map((c) => stem(c.replace(/^(backend|cli)\/src\//, '').replace(/^src\//, ''))));
    const importerStems = importers.map((i) =>
      stem(
        i
          .replace(/^backend\/src\//, '')
          .replace(/^cli\/src\//, '')
          .replace(/^web\/src\//, ''),
      ),
    );
    const stale = [...claimedStems].filter(
      (c) => !importerStems.some((i) => i === c || i.endsWith('/' + c) || i.endsWith(c)),
    );
    if (stale.length > 0) {
      consumerMismatches.push({
        file: src.path,
        header,
        importers,
      });
      findings.push({
        file: src.path,
        name: 'Consumers header',
        kind: 'header',
        line: 1,
        reason: `Header may list stale consumers: ${stale.join(', ')}. Live importers: ${importers.join(', ') || '(none)'}.`,
        severity: 'low',
      });
    }
  }

  // Dependency drift
  const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const webPkg = JSON.parse(readFileSync(join(ROOT, 'web/package.json'), 'utf8'));
  const knownTooling = new Set([
    'typescript',
    'typescript-7',
    'tsx',
    '@types/node',
    '@types/react',
    '@types/react-dom',
    '@eslint/js',
    'eslint',
    'globals',
    'typescript-eslint',
    'eslint-config-next',
    '@tailwindcss/postcss',
    'tailwindcss',
    'tw-animate-css',
    'shadcn',
    'react-dom', // peer of next/react
    'next',
  ]);

  function unusedPackageDeps(deps, label, scopePrefix) {
    const out = [];
    for (const dep of Object.keys(deps || {})) {
      if (knownTooling.has(dep)) continue;
      if (dep.startsWith('@types/')) continue;
      const count = packageImportCounts.get(dep) ?? 0;
      // also check CSS / config references in text
      const mentioned = sources.some(
        (s) =>
          (scopePrefix ? s.path.startsWith(scopePrefix) : true) &&
          (s.text.includes(`from '${dep}`) ||
            s.text.includes(`from "${dep}`) ||
            s.text.includes(`require('${dep}`) ||
            s.text.includes(`"${dep}"`) ||
            s.text.includes(`'${dep}'`)),
      );
      if (count === 0 && !mentioned) {
        out.push({ package: dep, scope: label, severity: 'medium' });
      }
    }
    return out;
  }

  const unusedDeps = [
    ...unusedPackageDeps(rootPkg.dependencies, 'root.dependencies', null),
    ...unusedPackageDeps(rootPkg.devDependencies, 'root.devDependencies', null),
    ...unusedPackageDeps(webPkg.dependencies, 'web.dependencies', 'web/'),
    ...unusedPackageDeps(webPkg.devDependencies, 'web.devDependencies', 'web/'),
  ];

  // Suppressions / debt markers
  const debtMarkers = [];
  for (const src of sources) {
    const lines = src.text.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/eslint-disable|@ts-ignore|@ts-expect-error|TODO|FIXME|HACK|XXX/.test(line)) {
        debtMarkers.push({
          file: src.path,
          line: idx + 1,
          text: line.trim().slice(0, 160),
        });
      }
    });
  }

  // Complexity ranking — product code first
  const productComplexity = complexityHits.filter((h) => isProductSource(h.file));
  const toolingComplexity = complexityHits.filter((h) => !isProductSource(h.file));
  productComplexity.sort((a, b) => b.score - a.score || b.complexity - a.complexity);
  toolingComplexity.sort((a, b) => b.score - a.score || b.complexity - a.complexity);
  complexityHits.sort((a, b) => b.score - a.score || b.complexity - a.complexity);
  largeFiles.sort((a, b) => b.lines - a.lines);
  unusedExports.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  overExports.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  unusedFiles.sort((a, b) => a.file.localeCompare(b.file));
  // Prefer product-code duplicate clusters in the report
  const productDuplicates = duplicates.filter((d) =>
    d.occurrences.some((o) => isProductSource(o.file)),
  );
  duplicates.sort((a, b) => b.occurrences.length - a.occurrences.length);
  productDuplicates.sort((a, b) => b.occurrences.length - a.occurrences.length);

  // Area stats
  const areaStats = {};
  for (const src of sources) {
    areaStats[src.area] ??= { files: 0, lines: 0 };
    areaStats[src.area].files += 1;
    areaStats[src.area].lines += src.lines;
  }

  // Recommendations synthesized from findings
  const recommendations = [];
  if (productComplexity.some((h) => h.complexity >= 35 || h.loc >= 200)) {
    recommendations.push({
      priority: 'P0',
      title: 'Split highest-complexity product functions',
      detail:
        'Extract stage/gate helpers from CLI Shell/SelectionApp, DeployLauncher, deployBackend, ControlTowerBackend, and CLI runAction. Prefer pure helpers with single responsibility.',
    });
  }
  if (unusedExports.filter((e) => e.severity === 'high').length > 0) {
    recommendations.push({
      priority: 'P1',
      title: 'Delete high-confidence dead exports',
      detail: `${unusedExports.filter((e) => e.severity === 'high').length} exports have no importers and no external references. Remove after a quick dynamic-use check.`,
    });
  }
  if (overExports.length > 0) {
    recommendations.push({
      priority: 'P1',
      title: 'Un-export same-module-only symbols',
      detail: `${overExports.length} symbols are exported but only used inside their defining file. Drop \`export\` to shrink the public surface (especially backend AWS helpers).`,
    });
  }
  if (unusedFiles.length > 0) {
    recommendations.push({
      priority: 'P1',
      title: 'Investigate orphan modules',
      detail: `${unusedFiles.length} modules have zero static importers. Confirm dynamic/framework entry before deletion.`,
    });
  }
  if (productDuplicates.length > 0) {
    recommendations.push({
      priority: 'P2',
      title: 'Collapse duplicate product helpers',
      detail: `${productDuplicates.length} exact duplicate bodies span product files (e.g. artifactEnv, httpStatusText). Keep one copy in backend and import it.`,
    });
  }
  if (unusedDeps.length > 0) {
    recommendations.push({
      priority: 'P2',
      title: 'Remove unused dependencies',
      detail: unusedDeps.map((d) => `${d.package} (${d.scope})`).join(', '),
    });
  }
  recommendations.push({
    priority: 'P2',
    title: 'Keep complexity under thresholds',
    detail:
      'Target cyclomatic complexity ≤ 15 and function LOC ≤ 80 for new code. Enforce via review checklist / optional eslint complexity rule.',
  });

  // Build HTML
  const summary = {
    filesScanned: sources.length,
    totalLines: sources.reduce((a, s) => a + s.lines, 0),
    unusedFiles: unusedFiles.length,
    unusedExports: unusedExports.length,
    overExports: overExports.length,
    complexityHotspots: productComplexity.length,
    duplicateClusters: productDuplicates.length,
    unusedDeps: unusedDeps.length,
    debtMarkers: debtMarkers.length,
    consumerMismatches: consumerMismatches.length,
  };

  const tableRows = (rows, cols) =>
    rows
      .map(
        (r) =>
          `<tr>${cols
            .map((c) => {
              const v = typeof c === 'function' ? c(r) : r[c];
              return `<td>${v}</td>`;
            })
            .join('')}</tr>`,
      )
      .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>UnitSync Control Tower — Code Health Analysis</title>
<style>
  :root {
    --bg: #0f1419;
    --panel: #1a222c;
    --panel-2: #222b36;
    --text: #e7ecf1;
    --muted: #9aa7b5;
    --accent: #3d9cf0;
    --high: #f07178;
    --medium: #e6b450;
    --low: #7fd99a;
    --info: #7aa2f7;
    --border: #2c3642;
    --mono: "IBM Plex Mono", "SFMono-Regular", ui-monospace, Menlo, Consolas, monospace;
    --sans: "IBM Plex Sans", "Segoe UI", system-ui, sans-serif;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: var(--sans);
    background:
      radial-gradient(1200px 600px at 10% -10%, #1c3a55 0%, transparent 55%),
      radial-gradient(900px 500px at 100% 0%, #2a3340 0%, transparent 50%),
      var(--bg);
    color: var(--text);
    line-height: 1.5;
  }
  header.hero {
    padding: 3rem 2rem 2rem;
    border-bottom: 1px solid var(--border);
  }
  header.hero h1 {
    margin: 0 0 0.35rem;
    font-size: clamp(1.8rem, 3vw, 2.6rem);
    letter-spacing: -0.02em;
  }
  header.hero p { margin: 0; color: var(--muted); max-width: 60rem; }
  .meta { margin-top: 1rem; font-family: var(--mono); font-size: 0.85rem; color: var(--muted); }
  main { padding: 1.5rem 2rem 4rem; max-width: 1200px; margin: 0 auto; }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 0.75rem;
    margin: 1.25rem 0 2rem;
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 1rem;
  }
  .card .n { font-size: 1.6rem; font-weight: 700; font-family: var(--mono); }
  .card .l { color: var(--muted); font-size: 0.8rem; margin-top: 0.25rem; }
  section {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 1.25rem 1.35rem;
    margin-bottom: 1.25rem;
  }
  section h2 {
    margin: 0 0 0.75rem;
    font-size: 1.15rem;
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
  }
  section h2 .count {
    font-family: var(--mono);
    font-size: 0.8rem;
    color: var(--muted);
    font-weight: 500;
  }
  p.lead { color: var(--muted); margin: 0 0 1rem; }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.9rem;
  }
  th, td {
    text-align: left;
    padding: 0.55rem 0.6rem;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }
  th {
    color: var(--muted);
    font-weight: 600;
    font-size: 0.78rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  tr:hover td { background: var(--panel-2); }
  code, .mono { font-family: var(--mono); font-size: 0.84em; }
  .sev {
    display: inline-block;
    padding: 0.1rem 0.45rem;
    border-radius: 999px;
    font-size: 0.72rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .sev-high { background: color-mix(in oklab, var(--high) 25%, transparent); color: var(--high); }
  .sev-medium { background: color-mix(in oklab, var(--medium) 25%, transparent); color: var(--medium); }
  .sev-low { background: color-mix(in oklab, var(--low) 25%, transparent); color: var(--low); }
  .sev-info { background: color-mix(in oklab, var(--info) 25%, transparent); color: var(--info); }
  .pill {
    display: inline-block;
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 0.15rem 0.45rem;
    font-family: var(--mono);
    font-size: 0.78rem;
  }
  .prio {
    font-family: var(--mono);
    font-weight: 700;
    color: var(--accent);
  }
  nav.toc {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin: 1rem 0 0;
  }
  nav.toc a {
    color: var(--text);
    text-decoration: none;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 0.35rem 0.75rem;
    font-size: 0.85rem;
  }
  nav.toc a:hover { border-color: var(--accent); color: var(--accent); }
  details { margin-top: 0.5rem; }
  summary { cursor: pointer; color: var(--accent); }
  .empty { color: var(--muted); font-style: italic; }
  footer {
    margin-top: 2rem;
    color: var(--muted);
    font-size: 0.85rem;
  }
  @media (max-width: 720px) {
    header.hero, main { padding-left: 1rem; padding-right: 1rem; }
    table { display: block; overflow-x: auto; }
  }
</style>
</head>
<body>
  <header class="hero">
    <h1>UnitSync Control Tower</h1>
    <p>Repository code-health analysis: dead / unused / unwanted code, AST complexity hotspots, and reduction recommendations. Static TypeScript AST + import-graph scan (no runtime execution).</p>
    <div class="meta">Generated ${escapeHtml(GENERATED_AT)} · branch analysis · ${summary.filesScanned} files · ${summary.totalLines.toLocaleString()} lines</div>
    <nav class="toc">
      <a href="#summary">Summary</a>
      <a href="#recommendations">Recommendations</a>
      <a href="#unused-files">Unused files</a>
      <a href="#unused-exports">Dead exports</a>
      <a href="#over-exports">Over-exports</a>
      <a href="#complexity">Complexity</a>
      <a href="#duplicates">Duplicates</a>
      <a href="#deps">Dependencies</a>
      <a href="#debt">Debt markers</a>
      <a href="#method">Method</a>
    </nav>
  </header>
  <main>
    <section id="summary">
      <h2>Executive summary</h2>
      <p class="lead">Scan covers <code>backend/</code>, <code>cli/</code>, <code>web/src/</code>, <code>tests/</code>, and <code>scripts/</code>. Entry points (CLI index, control-tower facade, Next.js app routes) are treated as live roots. Findings are candidates for cleanup — confirm dynamic use before deleting.</p>
      <div class="cards">
        <div class="card"><div class="n">${summary.filesScanned}</div><div class="l">Files scanned</div></div>
        <div class="card"><div class="n">${summary.unusedFiles}</div><div class="l">Orphan modules</div></div>
        <div class="card"><div class="n">${summary.unusedExports}</div><div class="l">Dead / unused exports</div></div>
        <div class="card"><div class="n">${summary.overExports}</div><div class="l">Over-exported locals</div></div>
        <div class="card"><div class="n">${summary.complexityHotspots}</div><div class="l">Product complexity hits</div></div>
        <div class="card"><div class="n">${summary.duplicateClusters}</div><div class="l">Product duplicates</div></div>
        <div class="card"><div class="n">${summary.unusedDeps}</div><div class="l">Unused deps</div></div>
        <div class="card"><div class="n">${summary.debtMarkers}</div><div class="l">Debt markers</div></div>
      </div>
      <h3>Inventory by area</h3>
      <table>
        <thead><tr><th>Area</th><th>Files</th><th>Lines</th></tr></thead>
        <tbody>
          ${Object.entries(areaStats)
            .sort((a, b) => b[1].lines - a[1].lines)
            .map(
              ([area, s]) =>
                `<tr><td>${escapeHtml(area)}</td><td class="mono">${s.files}</td><td class="mono">${s.lines.toLocaleString()}</td></tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </section>

    <section id="recommendations">
      <h2>Complexity reduction plan <span class="count">${recommendations.length}</span></h2>
      <table>
        <thead><tr><th>Priority</th><th>Action</th><th>Detail</th></tr></thead>
        <tbody>
          ${recommendations
            .map(
              (r) =>
                `<tr><td class="prio">${escapeHtml(r.priority)}</td><td>${escapeHtml(r.title)}</td><td>${escapeHtml(r.detail)}</td></tr>`,
            )
            .join('')}
        </tbody>
      </table>
      <h3>Suggested refactor order</h3>
      <ol>
        <li>Split the top complexity hotspots (deploy orchestration, CLI dispatch, large web launchers) into pure stage helpers.</li>
        <li>Delete or un-export symbols with zero importers after a quick grep for string/dynamic references.</li>
        <li>Deduplicate identical helper bodies across CLI/web presentation layers — keep behavior in <code>backend/</code>.</li>
        <li>Optionally enable ESLint <code>complexity</code> / max-lines-per-function as warn-only for new code.</li>
      </ol>
    </section>

    <section id="unused-files">
      <h2>Possibly unused modules <span class="count">${unusedFiles.length}</span></h2>
      <p class="lead">No static importer edges in the TypeScript import graph. Next.js route files and CLI/test entries are excluded when recognized.</p>
      ${
        unusedFiles.length === 0
          ? '<p class="empty">None detected.</p>'
          : `<table>
        <thead><tr><th>Severity</th><th>File</th><th>Reason</th></tr></thead>
        <tbody>
          ${tableRows(unusedFiles, [
            (r) => `<span class="sev ${severityClass(r.severity)}">${r.severity}</span>`,
            (r) => `<code>${escapeHtml(r.file)}</code>`,
            (r) => escapeHtml(r.reason),
          ])}
        </tbody>
      </table>`
      }
    </section>

    <section id="unused-exports">
      <h2>Dead / unused exports <span class="count">${unusedExports.length}</span></h2>
      <p class="lead">Named exports with no static import consumers. High severity = no external textual hits either. Next.js route contracts (<code>GET</code>/<code>metadata</code>/…) are excluded. Web→backend <code>dist/</code> imports are remapped to source.</p>
      ${
        unusedExports.length === 0
          ? '<p class="empty">None detected.</p>'
          : `<table>
        <thead><tr><th>Severity</th><th>Symbol</th><th>Kind</th><th>Location</th><th>Notes</th></tr></thead>
        <tbody>
          ${tableRows(unusedExports.slice(0, 200), [
            (r) => `<span class="sev ${severityClass(r.severity)}">${r.severity}</span>`,
            (r) => `<code>${escapeHtml(r.name)}</code>`,
            (r) => escapeHtml(r.kind),
            (r) => `<code>${escapeHtml(r.file)}:${r.line}</code>`,
            (r) => escapeHtml(r.reason),
          ])}
        </tbody>
      </table>
      ${
        unusedExports.length > 200
          ? `<p class="lead">Showing 200 of ${unusedExports.length}.</p>`
          : ''
      }`
      }
    </section>

    <section id="over-exports">
      <h2>Over-exported locals <span class="count">${overExports.length}</span></h2>
      <p class="lead">Symbols marked <code>export</code> but only referenced inside their defining module (or unused shadcn kit surface). Not dead — candidates to drop <code>export</code> / thin kits. Severity <code>info</code> = reserved shadcn primitives.</p>
      ${
        overExports.length === 0
          ? '<p class="empty">None detected.</p>'
          : `<table>
        <thead><tr><th>Severity</th><th>Symbol</th><th>Kind</th><th>Location</th><th>Notes</th></tr></thead>
        <tbody>
          ${tableRows(overExports.slice(0, 200), [
            (r) => `<span class="sev ${severityClass(r.severity)}">${r.severity}</span>`,
            (r) => `<code>${escapeHtml(r.name)}</code>`,
            (r) => escapeHtml(r.kind),
            (r) => `<code>${escapeHtml(r.file)}:${r.line}</code>`,
            (r) => escapeHtml(r.reason),
          ])}
        </tbody>
      </table>`
      }
    </section>

    <section id="complexity">
      <h2>AST complexity hotspots (product) <span class="count">${productComplexity.length}</span></h2>
      <p class="lead">Cyclomatic complexity from AST control-flow nodes (<code>if</code>/<code>for</code>/<code>case</code>/<code>&&</code>/<code>||</code>/<code>??</code>/<code>catch</code>/ternary). Score = complexity×2 + LOC/20 + nest + max(0, params−4). Threshold: complexity ≥ 10, LOC ≥ 80, nest ≥ 8, or score ≥ 20. Analysis/tooling scripts listed separately below.</p>
      ${
        productComplexity.length === 0
          ? '<p class="empty">None above threshold.</p>'
          : `<table>
        <thead><tr><th>Score</th><th>Complexity</th><th>LOC</th><th>Nest</th><th>Params</th><th>Symbol</th><th>Location</th></tr></thead>
        <tbody>
          ${tableRows(productComplexity.slice(0, 60), [
            (r) => `<span class="pill">${r.score}</span>`,
            (r) => `<span class="mono">${r.complexity}</span>`,
            (r) => `<span class="mono">${r.loc}</span>`,
            (r) => `<span class="mono">${r.nestDepth}</span>`,
            (r) => `<span class="mono">${r.params}</span>`,
            (r) => `<code>${escapeHtml(r.name)}</code>`,
            (r) => `<code>${escapeHtml(r.file)}:${r.line}</code>`,
          ])}
        </tbody>
      </table>`
      }
      <h3>Large product files (≥ 400 lines)</h3>
      ${
        largeFiles.filter((f) => isProductSource(f.file)).length === 0
          ? '<p class="empty">None.</p>'
          : `<table>
        <thead><tr><th>File</th><th>Area</th><th>Lines</th></tr></thead>
        <tbody>
          ${tableRows(
            largeFiles.filter((f) => isProductSource(f.file)),
            [
              (r) => `<code>${escapeHtml(r.file)}</code>`,
              (r) => escapeHtml(r.area),
              (r) => `<span class="mono">${r.lines}</span>`,
            ],
          )}
        </tbody>
      </table>`
      }
      ${
        toolingComplexity.length
          ? `<details><summary>Tooling / test / script complexity (${toolingComplexity.length})</summary>
      <table>
        <thead><tr><th>Score</th><th>Complexity</th><th>LOC</th><th>Symbol</th><th>Location</th></tr></thead>
        <tbody>
          ${tableRows(toolingComplexity.slice(0, 30), [
            (r) => `<span class="pill">${r.score}</span>`,
            (r) => `<span class="mono">${r.complexity}</span>`,
            (r) => `<span class="mono">${r.loc}</span>`,
            (r) => `<code>${escapeHtml(r.name)}</code>`,
            (r) => `<code>${escapeHtml(r.file)}:${r.line}</code>`,
          ])}
        </tbody>
      </table></details>`
          : ''
      }
    </section>

    <section id="duplicates">
      <h2>Duplicate / near-identical bodies (product) <span class="count">${productDuplicates.length}</span></h2>
      <p class="lead">SHA-1 fingerprint of normalized function source (≥ 80 chars). Exact duplicates across files; clusters that only exist in tests are omitted here.</p>
      ${
        productDuplicates.length === 0
          ? '<p class="empty">None detected.</p>'
          : productDuplicates
              .slice(0, 30)
              .map(
                (d) => `<details>
          <summary><code>${escapeHtml(d.fingerprint)}</code> — ${d.occurrences.length} occurrences</summary>
          <ul>${d.occurrences
            .map(
              (o) =>
                `<li><code>${escapeHtml(o.file)}:${o.line}</code> — <code>${escapeHtml(o.name)}</code></li>`,
            )
            .join('')}</ul>
        </details>`,
              )
              .join('')
      }
    </section>

    <section id="deps">
      <h2>Dependency drift <span class="count">${unusedDeps.length}</span></h2>
      <p class="lead">Packages with no import/require/string reference in source (tooling packages excluded).</p>
      ${
        unusedDeps.length === 0
          ? '<p class="empty">No unused runtime dependencies detected (after tooling exclusions).</p>'
          : `<table>
        <thead><tr><th>Severity</th><th>Package</th><th>Scope</th></tr></thead>
        <tbody>
          ${tableRows(unusedDeps, [
            (r) => `<span class="sev ${severityClass(r.severity)}">${r.severity}</span>`,
            (r) => `<code>${escapeHtml(r.package)}</code>`,
            (r) => escapeHtml(r.scope),
          ])}
        </tbody>
      </table>`
      }
      <h3>Most imported packages</h3>
      <table>
        <thead><tr><th>Package</th><th>Import sites</th></tr></thead>
        <tbody>
          ${[...packageImportCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 25)
            .map(
              ([pkg, n]) =>
                `<tr><td><code>${escapeHtml(pkg)}</code></td><td class="mono">${n}</td></tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </section>

    <section id="debt">
      <h2>Debt markers &amp; suppressions <span class="count">${debtMarkers.length}</span></h2>
      ${
        debtMarkers.length === 0
          ? '<p class="empty">None.</p>'
          : `<table>
        <thead><tr><th>Location</th><th>Text</th></tr></thead>
        <tbody>
          ${tableRows(debtMarkers, [
            (r) => `<code>${escapeHtml(r.file)}:${r.line}</code>`,
            (r) => `<code>${escapeHtml(r.text)}</code>`,
          ])}
        </tbody>
      </table>`
      }
      ${
        findings.length
          ? `<h3>Consumer header notes</h3>
      <table>
        <thead><tr><th>Severity</th><th>File</th><th>Finding</th></tr></thead>
        <tbody>
          ${tableRows(findings, [
            (r) => `<span class="sev ${severityClass(r.severity)}">${r.severity}</span>`,
            (r) => `<code>${escapeHtml(r.file)}</code>`,
            (r) => escapeHtml(r.reason),
          ])}
        </tbody>
      </table>`
          : ''
      }
    </section>

    <section id="method">
      <h2>Method</h2>
      <ul>
        <li><strong>Parser:</strong> TypeScript compiler API (<code>typescript@${escapeHtml(ts.version)}</code>) — full AST walk, not regex-only.</li>
        <li><strong>Dead code:</strong> import graph from static <code>import</code>/<code>export … from</code>/<code>import()</code>/<code>require()</code>; unused named exports; orphan modules.</li>
        <li><strong>Complexity:</strong> classic cyclomatic complexity over AST decision points + size/nesting composite score.</li>
        <li><strong>Duplicates:</strong> whitespace-normalized function body hashes.</li>
        <li><strong>Limits:</strong> does not execute code; may miss string-based dynamic requires, reflection, and some type-only cross-package uses. shadcn <code>components/ui/*</code> reserved primitives are excluded from orphan-file reporting.</li>
      </ul>
      <p>Regenerate with:</p>
      <pre class="mono">node scripts/analysis/code-health.mjs</pre>
    </section>

    <footer>
      Analysis artifact for UnitSync Control Tower. Not a substitute for the required reviewer lanes in <code>.agents/</code>.
    </footer>
  </main>
  <script type="application/json" id="analysis-data">
${JSON.stringify(
  {
    generatedAt: GENERATED_AT,
    summary,
    areaStats,
    unusedFiles,
    unusedExports,
    overExports,
    complexityHits: productComplexity,
    toolingComplexity,
    largeFiles,
    duplicates: productDuplicates,
    unusedDeps,
    debtMarkers,
    findings,
    recommendations,
  },
  null,
  2,
).replace(/</g, '\\u003c')}
  </script>
</body>
</html>
`;

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, html, 'utf8');

  console.log(`Wrote ${relative(ROOT, OUT)}`);
  console.log(JSON.stringify(summary, null, 2));
}

main();
