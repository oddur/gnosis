import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { USAGE_FEATURES } from '../lib/model-usage';

/**
 * The usage history's coverage guard (docs: the usage report design, section 3). Every model call in app code (src/
 * and lib/, not scripts/ or tests/) must be recorded with what it was for:
 *
 * - its kind: a call to `generate` or `quick` with the options written out (`systemPrompt` and `model`) names a
 *   `usageKind`;
 * - its feature: app code reaches a provider through `providerFor(name, feature)`, which sets the feature, or calls
 *   `getProvider(name).generate/quick` directly inside `withUsageFeature(...)`. `providerWithin(name, fallback)`, which
 *   keeps the caller's feature, is only for the explanation pipeline, whose entry points set it (ALLOW_WITHIN).
 *
 * The providers themselves (lib/providers/, lib/provider.ts) are where rows are written, and are not checked.
 */
const ROOTS = ['src', 'lib'];
const SKIP = [/^lib\/providers\//, /^lib\/provider\.ts$/, /\.d\.ts$/];
/** Where `providerWithin` may be called: inside these functions, which only run under a feature their callers set. */
const ALLOW_WITHIN: Partial<Record<string, string[] | 'file'>> = {
  // Under runBackgroundGeneration's countModelUsage: `explanation`, or `briefing` for a proactive review.
  'src/main.ts': ['runExplanationGeneration'],
  // generateReviewGuide, planReview, generateSlide and finalizeReviewOverview: called only by runExplanationGeneration
  // (checked below).
  'lib/agent.ts': 'file',
};
const FEATURES = new Set<string>(USAGE_FEATURES);

function sourceFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.tsx?$/.test(entry.name)) files.push(file.split(path.sep).join('/'));
    }
  };
  for (const root of ROOTS) walk(root);
  return files.filter((file) => !SKIP.some((skip) => skip.test(file))).sort();
}

interface Found {
  problems: string[];
  /** `file: feature` for each providerFor call and each withUsageFeature entry point. */
  entries: string[];
  /** Direct and wrapped provider calls seen, for the count. */
  calls: number;
}

const calleeName = (call: ts.CallExpression) => {
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : undefined;
};
/** The node's ancestors, nearest first. */
const ancestors = (node: ts.Node): ts.Node[] => {
  const found: ts.Node[] = [];
  // The source file's parent is undefined at run time, whatever the type says.
  for (let at = node.parent as ts.Node | undefined; at !== undefined; at = at.parent as ts.Node | undefined) found.push(at);
  return found;
};
const enclosingFunctionName = (node: ts.Node): string | undefined => {
  const fn = ancestors(node).find((at): at is ts.FunctionDeclaration => ts.isFunctionDeclaration(at) && !!at.name);
  return fn?.name?.text;
};
const insideCallTo = (node: ts.Node, name: string): ts.CallExpression | undefined =>
  ancestors(node).find(
    (at): at is ts.CallExpression =>
      ts.isCallExpression(at) && calleeName(at) === name && at.arguments.some((arg) => arg.pos <= node.pos && node.end <= arg.end)
  );

/** The guard's findings for one file's text. */
export function checkUsageCoverage(file: string, text: string): Found {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Found = { problems: [], entries: [], calls: 0 };
  const where = (node: ts.Node) => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      const calleeText = node.expression.getText(source);
      // Kind: options written out at a generate or quick call name what the call is for.
      if (name === 'generate' || name === 'quick') {
        const options = node.arguments.at(0);
        if (options && ts.isObjectLiteralExpression(options)) {
          const keys = new Set(options.properties.map((p) => (p.name ? p.name.getText(source) : '')));
          if (keys.has('systemPrompt') && keys.has('model') && !keys.has('usageKind'))
            found.problems.push(`${where(node)}: ${calleeText.slice(0, 60)} has no usageKind`);
        }
      }
      // Feature, direct: getProvider(...) only as the receiver of generate/quick, inside withUsageFeature.
      if (/\bgetProvider\b/.test(calleeText) && !ts.isPropertyAccessExpression(node.expression)) {
        found.calls++;
        const parent = node.parent;
        const used =
          ts.isPropertyAccessExpression(parent) &&
          (parent.name.text === 'generate' || parent.name.text === 'quick') &&
          ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent;
        const scoped = insideCallTo(node, 'withUsageFeature');
        if (!used) found.problems.push(`${where(node)}: keep getProvider(...) to a direct .generate/.quick call, or use providerFor`);
        else if (!scoped) found.problems.push(`${where(node)}: a provider call outside withUsageFeature: use providerFor(name, feature)`);
        else {
          const feature = scoped.arguments.at(0);
          found.entries.push(`${file}: ${feature && ts.isStringLiteral(feature) ? feature.text : String(feature?.getText(source))}`);
        }
      }
      // Feature, wrapped: providerFor names a known feature.
      if (name === 'providerFor' && ts.isIdentifier(node.expression)) {
        found.calls++;
        const feature = node.arguments.at(1);
        if (!feature || !ts.isStringLiteral(feature) || !FEATURES.has(feature.text))
          found.problems.push(`${where(node)}: providerFor needs a feature from USAGE_FEATURES`);
        else found.entries.push(`${file}: ${feature.text}`);
      }
      if (name === 'providerWithin' && ts.isIdentifier(node.expression)) {
        found.calls++;
        const allowed = ALLOW_WITHIN[file];
        const fn = enclosingFunctionName(node);
        if (!allowed || (allowed !== 'file' && (!fn || !allowed.includes(fn))))
          found.problems.push(
            `${where(node)}: providerWithin keeps the caller's feature; outside the explanation pipeline use providerFor`
          );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

void test('every model call in app code names its kind and runs under a feature', () => {
  const problems: string[] = [];
  const entries = new Set<string>();
  let calls = 0;
  for (const file of sourceFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    if (!/\b(generate|quick|getProvider|providerFor|providerWithin)\b/.test(text)) continue;
    const found = checkUsageCoverage(file, text);
    problems.push(...found.problems);
    for (const entry of found.entries) entries.add(entry);
    calls += found.calls;
  }
  assert.deepEqual(problems, []);
  assert.ok(calls >= 20, `found ${calls} provider calls: the scan still sees the app's calls`);
  // The entry points and their features. A new one is added here on purpose.
  assert.deepEqual([...entries].sort(), [
    'lib/github.ts: imports',
    'src/brief-service.ts: write-brief',
    'src/explainer-service.ts: exploration',
    'src/main.ts: chat',
    'src/main.ts: conflict',
    'src/main.ts: cross-check',
    'src/main.ts: draw',
    'src/main.ts: file-chat',
    'src/main.ts: research',
    'src/main.ts: schema',
    'src/main.ts: symbol-notes',
    'src/since-review-service.ts: since-review',
    'src/workbench-service.ts: briefing',
  ]);
});

void test('the explanation pipeline (lib/agent.ts) runs only inside runExplanationGeneration', () => {
  const main = fs.readFileSync('src/main.ts', 'utf8');
  const source = ts.createSourceFile('src/main.ts', main, ts.ScriptTarget.Latest, true);
  const pipeline = new Set(['generateReviewGuide', 'planReview', 'generateSlide', 'finalizeReviewOverview']);
  const outside: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && pipeline.has(node.expression.text)) {
      if (enclosingFunctionName(node) !== 'runExplanationGeneration') outside.push(node.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.deepEqual(outside, []);
  // runExplanationGeneration runs only through runBackgroundGeneration, which sets the feature and the run.
  const runs = [...main.matchAll(/\brunExplanationGeneration\(/g)].length;
  assert.equal(runs, 2, 'its declaration and the one call in runBackgroundGeneration');
  assert.match(main, /countModelUsage\(feature, request\.prUrl, \(\) => runExplanationGeneration\(\.\.\.args\)/);
});

void test('the guard catches a call without a kind, and a provider call outside a feature', () => {
  const missingKind = checkUsageCoverage(
    'src/new-feature.ts',
    "export const ask = () => providerFor('claude', 'chat').generate({ systemPrompt: 'x', content: 'y', model: 'm', thinking: false });"
  );
  assert.match(missingKind.problems.join('\n'), /src\/new-feature\.ts:1: providerFor.*has no usageKind/);
  const unscoped = checkUsageCoverage(
    'src/new-feature.ts',
    "export const ask = () => getProvider('claude').generate({ usageKind: 'chat', systemPrompt: 'x', content: 'y', model: 'm', thinking: false });"
  );
  assert.match(unscoped.problems.join('\n'), /outside withUsageFeature/);
  const kept = checkUsageCoverage('src/new-feature.ts', "const p = getProvider('claude'); void p.quick(options);");
  assert.match(kept.problems.join('\n'), /keep getProvider/);
  const within = checkUsageCoverage('src/new-feature.ts', "void providerWithin('claude', 'explanation').quick(options);");
  assert.match(within.problems.join('\n'), /providerWithin keeps the caller/);
  const unknownFeature = checkUsageCoverage('src/new-feature.ts', "void providerFor('claude', 'reports').quick(options);");
  assert.match(unknownFeature.problems.join('\n'), /needs a feature/);
  const fine = checkUsageCoverage(
    'src/new-feature.ts',
    "void withUsageFeature('chat', undefined, () => getProvider('claude').generate({ usageKind: 'chat', systemPrompt: 'x', content: 'y', model: 'm', thinking: false }));"
  );
  assert.deepEqual(fine.problems, []);
});
