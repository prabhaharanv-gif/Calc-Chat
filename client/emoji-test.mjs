// Every emoji offered by the picker must pass the rule the server uses: node emoji-test.mjs
import assert from 'assert';
import { readFileSync } from 'fs';
import { EMOJI_GROUPS, isEmoji } from './src/emoji.js';

const all = EMOJI_GROUPS.flatMap(([, list]) => list);
assert.deepEqual(all.filter((e) => !isEmoji(e)), [], 'every listed emoji is accepted');
for (const bad of ['a', 'ok', '<', '1', '😀😀', '', null]) assert.equal(isEmoji(bad), false, String(bad));
const rule = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').match(/const (?:ONE|ONE_EMOJI) = (.*);/)[1];
assert.equal(rule('./src/emoji.js'), rule('../server/index.js'), 'app and server use the same rule');
console.log(`ok  ${all.length} picker emojis accepted\n\nEMOJI TESTS PASSED`);
