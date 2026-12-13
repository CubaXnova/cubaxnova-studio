// Vigilante de tareas: no requiere credenciales, red ni workspace real.
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { watchAgent } from '../server/agent-watchdog.js';

async function prueba({ idleMs = 1500, maxMs = 2500, cancel = false, ignore = false, finish = false, touch = false, enPausa } = {}) {
  const code = finish ? 'setTimeout(()=>process.exit(0),50)' : (ignore ? 'process.on("SIGTERM",()=>{});' : '') + 'setInterval(()=>{},1000)';
  const child = spawn(process.execPath, ['-e', code], { detached: true, stdio: 'ignore' });
  const ac = new AbortController();
  const watchdog = watchAgent(child, { signal: ac.signal, idleMs, maxMs, graceMs: 100, enPausa });
  const closed = once(child, 'close');
  const timer = cancel ? setTimeout(() => ac.abort(), 300) : null;
  const keep = touch ? setInterval(() => watchdog.touch(), 40) : null;
  const [exit, sig] = await closed;
  const reason = watchdog.dispose(); clearTimeout(timer); clearInterval(keep);
  return { reason, exit, sig };
}

test('cierre normal: sin motivo de parada', async () => {
  const r = await prueba({ finish: true });
  assert.equal(r.reason, undefined); assert.equal(r.exit, 0);
});
test('inactividad: se corta', async () => {
  assert.match((await prueba({ idleMs: 250 })).reason, /sin actividad/);
});
test('cancelación: escala a SIGKILL si ignora SIGTERM', async () => {
  const r = await prueba({ cancel: true, ignore: true });
  assert.equal(r.reason, 'Detenido'); assert.equal(r.sig, 'SIGKILL');
});
test('límite total aunque haya actividad', async () => {
  assert.match((await prueba({ idleMs: 200, maxMs: 350, touch: true })).reason, /máximo/);
});
test('esperando permiso: la inactividad no corta, el límite total sí', async () => {
  assert.match((await prueba({ idleMs: 100, maxMs: 600, enPausa: () => true })).reason, /máximo/);
});
