// Lo usa guardia.sh: pregunta a Studio si se puede ejecutar un comando. Sale con 0 = sí, 1 = no.
import fs from 'node:fs';

const url = process.env.STUDIO_GUARDIA_URL;
const paseFile = process.env.STUDIO_GUARDIA_PASE;
const cmd = process.argv.slice(2).map((a) => (/^[\w./=:@%+-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');

try {
  if (!url || !paseFile) throw new Error('falta STUDIO_GUARDIA_URL o STUDIO_GUARDIA_PASE');
  const pase = fs.readFileSync(paseFile, 'utf8').trim();
  console.error(`Studio: esperando tu permiso para: ${cmd}`);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Studio-Pase': pase },
    body: JSON.stringify({ cmd, cwd: process.cwd() }),
    signal: AbortSignal.timeout(16 * 60 * 1000),
  });
  const data = await res.json().catch(() => ({}));
  process.exit(res.ok && data.ok === true ? 0 : 1);
} catch (e) {
  console.error(`Studio: no pude pedir permiso (${e.message}). Por seguridad, NO se ejecuta.`);
  process.exit(1);
}
