// "Typing..." signal: node typing-test.mjs
import assert from 'assert';
import { typingSender } from './src/typing.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sent = [];
const t = typingSender((on) => sent.push(on), { every: 100, idle: 500 });
t.input('h'); t.input('he'); t.input('hel');
assert.deepEqual(sent, [true], 'many keys, one signal');
await wait(350); // thinking, with text still in the box
assert.ok(sent.length >= 3 && sent.every(Boolean), 'stays on during a pause');
await wait(400);
assert.equal(sent.at(-1), false, 'switched off after a long silence');
const n = sent.length;
await wait(250);
assert.equal(sent.length, n, 'nothing more after that');
t.input('a'); t.input('');
assert.deepEqual(sent.slice(n), [true, false], 'emptying the box stops it');
t.stop(); t.input('   ');
assert.equal(sent.length, n + 2, 'nothing extra when there is nothing to stop');
t.input('abc'); t.stop();
assert.deepEqual(sent.slice(n + 2), [true, false], 'sending / closing the chat stops it');
console.log('ok  typing signal lasts while typing and always ends');
console.log('\nTYPING TESTS PASSED');
process.exit();
