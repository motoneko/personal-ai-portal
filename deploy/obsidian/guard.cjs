// Fail closed before starting the official client: this website only consumes a remote mirror.
const fs = require('node:fs');
const path = require('node:path');
function validate(config) {
  if (config.vaultPath !== '/vault' || config.syncMode !== 'mirror-remote') throw Error('Remote-mirror mode is required');
  if (!Array.isArray(config.allowTypes) || config.allowTypes.length || !Array.isArray(config.allowSpecialFiles) || config.allowSpecialFiles.length) throw Error('Attachments and application configuration sync must be disabled');
  if (!config.vaultId || !config.encryptionKey || !config.encryptionSalt || !config.host) throw Error('Vault setup is incomplete');
  if (!Array.isArray(config.ignoreFolders)) throw Error('Excluded folder configuration is missing');
}
module.exports = { validate };
if (require.main === module) {
  try {
    const base = path.join(process.env.XDG_CONFIG_HOME || '/config', 'obsidian-headless');
    if (!fs.readFileSync(path.join(base, 'auth_token'), 'utf8').trim()) throw Error('Account login is missing');
    const candidates = fs.readdirSync(path.join(base, 'sync')).map(id => path.join(base, 'sync', id, 'config.json')).filter(p => fs.existsSync(p)).map(p => JSON.parse(fs.readFileSync(p, 'utf8'))).filter(c => c.vaultPath === '/vault');
    if (candidates.length !== 1) throw Error('Exactly one configured vault is required');
    validate(candidates[0]);
    console.log('Read-only remote mirror configuration verified.');
  } catch {
    console.error('Obsidian sync setup is missing or unsafe; client was not started.');
    process.exitCode = 1;
  }
}
