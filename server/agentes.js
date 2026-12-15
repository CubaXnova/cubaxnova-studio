// Panel "En vivo": quién trabaja en qué. Sigue los eventos de una tarea y guarda, por cada agente
// (el principal y cada subagente al que delega), su tarea, su estado y su último paso.
//
// Cada ejecución de un agente tiene una clave `run`: 'p' para el principal y 'd1', 'd2'… para cada delegación.

export const ESTADOS = ['trabajando', 'esperando', 'permiso', 'pregunta', 'terminado', 'fallo', 'detenido'];
const FINAL = new Set(['terminado', 'fallo', 'detenido']);

const corto = (s, n = 160) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Convierte un paso de la IA (comando, edición, búsqueda…) en una frase corta para el panel. */
export function describirPaso(it = {}) {
  switch (it.kind) {
    case 'command_execution': return `Ejecuta: ${corto(it.command, 120)}`;
    case 'file_change': return `Edita: ${corto((it.changes || []).map((c) => String(c).split(' ').pop()).join(', '), 120)}`;
    case 'read': return `Lee: ${corto(it.text, 120)}`;
    case 'reasoning': return 'Pensando';
    case 'web_search': return `Busca: ${corto(it.text, 120)}`;
    case 'todo_list': return 'Planifica los pasos';
    case 'subagent': return `Usa un ayudante: ${corto(it.text, 100)}`;
    case 'agent_message': return 'Escribe la respuesta';
    default: return corto(`${it.kind || 'herramienta'} ${it.text || ''}`, 120);
  }
}

export function nuevoSeguimiento() {
  const agentes = new Map();
  let activo = null; // run del agente que tiene el turno ahora mismo
  const ahora = () => Date.now();

  function evento(ev) {
    if (!ev || !ev.run) return;
    let a = agentes.get(ev.run);
    switch (ev.type) {
      case 'turn':
        if (!a) {
          a = { run: ev.run, agentId: ev.agent || null, name: ev.name || ev.agent || 'Agente', parent: null, task: null, startedAt: ahora(), pasos: 0 };
          agentes.set(ev.run, a);
        } else a.name = ev.name || a.name;
        a.estado = 'trabajando';
        a.paso = a.pasos ? 'Junta los resultados' : 'Empezando';
        activo = ev.run;
        break;
      case 'delegation': {
        a = { run: ev.run, agentId: ev.agent || null, name: ev.name || ev.agent, parent: ev.parentRun || 'p', task: corto(ev.task, 300),
          startedAt: ahora(), pasos: 0, estado: 'trabajando', paso: 'Empezando' };
        agentes.set(ev.run, a);
        const padre = agentes.get(a.parent);
        if (padre && !FINAL.has(padre.estado)) { padre.estado = 'esperando'; padre.paso = `Espera a ${a.name}`; }
        activo = ev.run;
        break;
      }
      case 'item':
        if (!a) return;
        a.pasos += 1;
        a.paso = describirPaso(ev.item);
        break;
      case 'message':
        if (!a) return;
        if (ev.sub) {
          a.estado = /^ERROR:/.test(ev.text || '') ? 'fallo' : 'terminado';
          a.endedAt = ahora();
          a.resultado = corto(ev.text, 240);
        } else a.paso = 'Respondió';
        break;
      case 'pregunta':
        if (!a) return;
        a.estado = 'pregunta';
        a.paso = `Pregunta: ${corto(ev.pregunta, 140)}`;
        break;
      case 'pregunta-resuelta':
        if (!a || a.estado !== 'pregunta') return;
        a.estado = 'trabajando';
        a.paso = ev.respuesta ? 'Sigue con tu respuesta' : 'Sigue sin respuesta';
        break;
      default:
        return;
    }
    a.lastActivityAt = ahora();
  }

  /** Al terminar la tarea: los que no habían acabado quedan como terminados, fallidos o detenidos. */
  function cerrar(error) {
    const fin = error ? (error === 'Detenido' ? 'detenido' : 'fallo') : 'terminado';
    for (const a of agentes.values()) {
      if (FINAL.has(a.estado)) continue;
      a.estado = fin;
      a.endedAt = ahora();
    }
    activo = null;
  }

  /** Lo que ve el panel. Si la IA espera tu permiso, el agente que tiene el turno sale como "permiso". */
  function vista({ permisoPendiente = false } = {}) {
    return [...agentes.values()].map((a) => ({
      ...a,
      estado: permisoPendiente && a.run === activo && a.estado === 'trabajando' ? 'permiso' : a.estado,
      activo: a.run === activo,
    }));
  }

  /** Nombre del agente que tiene el turno (para decir quién pide permiso). */
  const nombreActivo = () => agentes.get(activo)?.name || null;

  return { evento, cerrar, vista, nombreActivo };
}
