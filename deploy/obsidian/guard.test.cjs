const test = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('./guard.cjs');
const config = {vaultPath:'/vault',syncMode:'mirror-remote',allowTypes:[],allowSpecialFiles:[],ignoreFolders:[],vaultId:'test',encryptionKey:'test-key',encryptionSalt:'test-salt',host:'test.invalid'};
test('accepts only a configured remote mirror', () => { assert.doesNotThrow(() => validate(config)); });
for (const patch of [{syncMode:undefined},{syncMode:'bidirectional'},{syncMode:'pull-only'},{vaultPath:'/other'},{allowTypes:['image']},{allowSpecialFiles:['community-plugin']},{encryptionKey:''},{ignoreFolders:undefined}]) {
 test('rejects unsafe or incomplete configuration '+JSON.stringify(patch), () => assert.throws(() => validate({...config,...patch})));
}
