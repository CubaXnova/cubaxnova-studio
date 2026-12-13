// Límites de ejecución por proceso; nunca reintenta cambios.
// enPausa(): si devuelve true (p. ej. la IA espera tu permiso), la inactividad no corta la tarea.
export function watchAgent(child, { signal, idleMs, maxMs, graceMs = 5000, enPausa = () => false }) {
  let reason, idle, hard, escalation, closed = false;
  const send = sig => {
    if (!child.pid) return;
    try { process.kill(-child.pid, sig); } catch (e) {
      if (e.code !== 'ESRCH') console.warn('Error al detener agente:', e.code);
    }
  };
  const stop = why => {
    if (closed || reason) return;
    reason = why;
    clearTimeout(idle); clearTimeout(hard);
    send('SIGTERM');
    escalation = setTimeout(() => send('SIGKILL'), graceMs);
  };
  const touch = () => {
    if (closed || reason) return;
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (enPausa()) return touch();
      stop('Tiempo de espera agotado: sin actividad durante ' + Math.round(idleMs / 1000) + ' s.');
    }, idleMs);
  };
  const abort = () => stop('Detenido');
  const dispose = () => {
    closed = true;
    clearTimeout(idle); clearTimeout(hard); clearTimeout(escalation);
    signal?.removeEventListener('abort', abort);
    return reason;
  };
  signal?.addEventListener('abort', abort, { once: true });
  hard = setTimeout(() => stop('Tiempo máximo de ejecución agotado.'), maxMs);
  touch();
  if (signal?.aborted) abort();
  return { touch, dispose };
}
