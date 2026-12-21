/* TOC — loader mínimo de .env (zero deps). Variáveis já definidas no ambiente têm prioridade. */
const fs = require('fs');

function loadEnv(file) {
  try {
    if (!file || !fs.existsSync(file)) return;
    const raw = fs.readFileSync(file, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!m) continue;
      let value = m[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (process.env[m[1]] == null) process.env[m[1]] = value;
    }
  } catch (e) {
    console.error('[env]', e.message);
  }
}

module.exports = { loadEnv };
