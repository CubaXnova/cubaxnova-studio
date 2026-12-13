// Pruebas aisladas: no requieren credenciales, red ni workspace real.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { watchAgent } from '../server/agent-watchdog.js';
async function trial(label, { idleMs = 1500, maxMs = 2500, cancel = false, ignore = false, finish = false, touch = false } = {}) {
  const code = finish ? 'setTimeout(()=>process.exit(0),50)' : (ignore ? 'process.on("SIGTERM",()=>{});' : '') + 'setInterval(()=>{},1000)';
  const child = spawn(process.execPath, ['-e', code], { detached: true, stdio: 'ignore' });
  const ac = new AbortController();
  const watchdog = watchAgent(child, { signal: ac.signal, idleMs, maxMs, graceMs: 100 });
  const closed = once(child, 'close');
  const timer = cancel ? setTimeout(() => ac.abort(), 500) : null;
  const keep = touch ? setInterval(() => watchdog.touch(), 40) : null;
  const [exit, sig] = await closed;
  const reason = watchdog.dispose(); clearTimeout(timer); clearInterval(keep);
  if (finish) { assert.equal(reason, undefined); assert.equal(exit, 0); }
  else if (cancel) assert.equal(reason, 'Detenido');
  else if (touch) assert.match(reason, /máximo/);
  else assert.match(reason, /sin actividad/);
  if (ignore) assert.equal(sig, 'SIGKILL');
  console.log(label + ': OK');
}
await trial('Cierre normal', { finish: true });
await trial('Inactividad', { idleMs: 250 });
await trial('Cancelación con escalado', { cancel: true, ignore: true });
await trial('Límite total pese a actividad', { idleMs: 200, maxMs: 350, touch: true });
