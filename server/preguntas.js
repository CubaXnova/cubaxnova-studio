// Preguntas de los agentes: cuando un agente no puede decidir algo solo, escribe en su respuesta
//   @preguntar: <pregunta concreta>
// La tarea se queda en pausa, Studio te enseña la pregunta (chat, panel En vivo, móvil y Telegram)
// y, cuando contestas, el agente sigue con tu respuesta. Si no contestas en 30 minutos, sigue con lo más prudente.
import crypto from 'node:crypto';

export const ESPERA_MS = 30 * 60 * 1000;
/** Máximo de preguntas por agente en una misma tarea (para que no se quede preguntando sin parar). */
export const MAX_POR_AGENTE = 3;

const PREGUNTA_RE = /^[ \t]*@preguntar[ \t]*:[ \t]*(.+)$/im;
const PREGUNTA_RE_G = /^[ \t]*@preguntar[ \t]*:[ \t]*(.+)$/gim;

/** Saca la primera línea "@preguntar: ..." de un texto. Devuelve la pregunta o null. */
export function sacarPregunta(texto) {
  const m = String(texto || '').match(PREGUNTA_RE);
  const q = m?.[1].trim();
  return q ? q.slice(0, 1000) : null;
}
/** Quita las líneas "@preguntar: ..." del texto que se enseña en el chat. */
export const quitarPreguntas = (texto) => String(texto || '').replace(PREGUNTA_RE_G, '').trim();

/** Lo que recibe el agente al volver: tu respuesta o el aviso de que no contestaste. */
export function promptRespuesta(respuesta) {
  return respuesta
    ? `Respuesta del usuario a tu pregunta:\n${respuesta}\n\nSigue con la tarea teniendo en cuenta esta respuesta.`
    : 'El usuario no respondió a tu pregunta a tiempo. Sigue con la opción más prudente (la que no borra, no publica y no gasta) y explica qué decidiste y por qué.';
}

// ---------- Preguntas pendientes ----------
const pendientes = new Map(); // id -> { id, run, agent, name, pregunta, chatId, at, resolve, timer }
let avisar = () => {};
/** Studio registra aquí cómo enseñar los eventos (chat, panel, móvil, Telegram). */
export function alAvisar(fn) { avisar = fn; }

const vista = (p) => ({ id: p.id, run: p.run, agent: p.agent, name: p.name, pregunta: p.pregunta, chatId: p.chatId, at: p.at });
export const lista = () => [...pendientes.values()].map(vista);
export const hayPendientes = () => pendientes.size > 0;

/** Un agente pregunta. Devuelve una promesa con tu respuesta (texto) o null si no contestaste o se detuvo. */
export function pedir({ run = null, agent = null, name = '', pregunta, chatId = null }, esperaMs = ESPERA_MS) {
  const p = {
    id: crypto.randomUUID(),
    run, agent, name: String(name || agent || 'Agente').slice(0, 120),
    pregunta: String(pregunta || '').slice(0, 1000),
    chatId,
    at: Date.now(),
  };
  return new Promise((resolve) => {
    p.resolve = resolve;
    p.timer = setTimeout(() => responder(p.id, null, 'tiempo'), esperaMs);
    pendientes.set(p.id, p);
    avisar({ type: 'pregunta', ...vista(p) });
  });
}

/** Tu respuesta (desde el chat, el panel o Telegram). Devuelve false si esa pregunta ya no existe. */
export function responder(id, respuesta, motivo) {
  const p = pendientes.get(id);
  if (!p) return false;
  const texto = typeof respuesta === 'string' ? respuesta.trim().slice(0, 4000) : '';
  if (!texto && !motivo) return false; // una respuesta vacía no cuenta
  pendientes.delete(id);
  clearTimeout(p.timer);
  p.resolve(texto || null);
  avisar({ type: 'pregunta-resuelta', id, run: p.run, chatId: p.chatId, respuesta: texto || null, motivo: motivo || 'respondida' });
  return true;
}

/** Al pulsar Detener se cierran todas las preguntas que estuvieran esperando. */
export function cancelarTodas() {
  for (const id of [...pendientes.keys()]) responder(id, null, 'detenido');
}
