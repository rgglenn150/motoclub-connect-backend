/**
 * Runs all tests and decides whether a version may be published (spec 023, FR-001).
 * Fails on any test that isn't listed in test/known-failures.json. A test file
 * with a time-out is run once more, alone, because some time out at random.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const known = JSON.parse(readFileSync('test/known-failures.json', 'utf8'));
const out = mkdtempSync(path.join(tmpdir(), 'checks-'));
let runs = 0;

function run(files) {
  runs += 1;
  const report = path.join(out, `${runs}.json`);
  const result = spawnSync(
    'npx',
    ['mocha', '--timeout', '10000', '--exit', '--reporter', 'json', '--reporter-option', `output=${report}`, 'test/setup.js', ...files],
    { stdio: ['ignore', 'ignore', 'inherit'] }
  );
  try {
    return JSON.parse(readFileSync(report, 'utf8'));
  } catch {
    console.error(`The tests stopped without a result (exit code ${result.status}).`);
    process.exit(1);
  }
}

const testsIn = (folder) =>
  readdirSync(folder, { recursive: true })
    .filter((name) => name.endsWith('.test.js'))
    .map((name) => `${folder}/${name}`);
// The 3D print shop has its own tests, in its own folder (shop/README.md).
const files = [...testsIn('test'), ...testsIn('shop/test')];
const first = run(files);
if (first.stats.passes === 0) {
  console.error('No test passed, so nothing was checked.');
  process.exit(1);
}

const isNew = (test) => !(test.fullTitle in known);
let failures = first.failures.filter(isNew);
const timedOut = failures.filter((test) => /Timeout of \d+ms exceeded/.test(test.err.message ?? ''));
for (const file of new Set(timedOut.map((test) => path.relative('.', test.file)))) {
  console.log(`Time-out in ${file}, trying it once more.`);
  failures = failures
    .filter((test) => path.relative('.', test.file) !== file)
    .concat(run([file]).failures.filter(isNew));
}

const failedTitles = new Set(first.failures.map((test) => test.fullTitle));
for (const title of Object.keys(known)) {
  if (!failedTitles.has(title)) console.log(`Not failing any more, remove it from the list: ${title}`);
}
console.log(`${first.stats.passes} passed, ${first.failures.length} failed, ${failures.length} of them new.`);
for (const test of failures) console.error(`\nFAILED: ${test.fullTitle}\n  ${test.err.message}`);
process.exit(failures.length > 0 ? 1 : 0);
