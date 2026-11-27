// Runs every test of the project: node run-tests.mjs   (or: npm test). Stops with an error if any of them fails.
import { spawnSync } from 'child_process';
import { readdirSync } from 'fs';

const list = [
  ...readdirSync('client').filter((f) => f.endsWith('-test.mjs')).map((f) => ['client', f]),
  ['server', 'test.mjs'], ['server', 'resilience-test.mjs'],
];
const failed = list.filter(([dir, file]) => {
  console.log(`\n== ${dir}/${file}`);
  return spawnSync(process.execPath, [file], { cwd: dir, stdio: 'inherit', timeout: 120000 }).status !== 0;
});
console.log(failed.length ? `\nFAILED: ${failed.map((f) => f.join('/')).join(', ')}` : `\nALL ${list.length} TEST FILES PASSED`);
process.exit(failed.length ? 1 : 0);
