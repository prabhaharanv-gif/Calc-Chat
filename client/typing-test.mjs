// "Typing..." signal: node typing-test.mjs
import assert from 'assert';
import { typingSender } from './src/typing.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sent = [];
const t = typingSender((on) => sent.push(on), { every: 200, idle: 150 });
t.input('h'); t.input('he'); t.input('hel');
assert.deepEqual(sent, [true], 'many keys, one signal');
await wait(250);
assert.deepEqual(sent, [true, false], 'stops after a pause');
t.input('a'); t.input('');
assert.deepEqual(sent.slice(2), [true, false], 'emptying the box stops it');
t.stop(); t.input('   ');
assert.equal(sent.length, 4, 'nothing extra when there is nothing to stop');
for (let i = 0; i < 6; i++) { t.input('abc'); await wait(60); }
assert.ok(sent.slice(4).filter(Boolean).length >= 2, 'long typing keeps telling');
t.stop();
assert.equal(sent.at(-1), false);
console.log('ok  typing signal is throttled and always ends');
console.log('\nTYPING TESTS PASSED');
