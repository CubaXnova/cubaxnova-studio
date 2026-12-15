import './_entorno.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.STUDIO_SIN_BOT = '1';
const preguntas = await import('../server/preguntas.js');
const { nuevoSeguimiento, describirPaso } = await import('../server/agentes.js');
const bot = await import('../server/telegram-bot.js');

test('@preguntar: se saca la pregunta y se quita del texto visible', () => {
  const texto = 'Miré el proyecto.\n@preguntar: ¿Uso MySQL o SQLite?\nNada más.';
  assert.equal(preguntas.sacarPregunta(texto), '¿Uso MySQL o SQLite?');
  assert.equal(preguntas.quitarPreguntas(texto), 'Miré el proyecto.\n\nNada más.');
  assert.equal(preguntas.sacarPregunta('Sin preguntas. Escribe @preguntar: en una línea propia'), null, 'solo cuenta al principio de línea');
  assert.equal(preguntas.sacarPregunta('@preguntar:   '), null, 'vacía no cuenta');
  assert.match(preguntas.promptRespuesta('SQLite'), /SQLite/);
  assert.match(preguntas.promptRespuesta(null), /prudente/);
});

test('preguntas: responder, vacía no vale, tiempo agotado y detener', async () => {
  const eventos = [];
  preguntas.alAvisar((ev) => eventos.push(ev));
  const p1 = preguntas.pedir({ run: 'p', agent: 'programador', name: 'Programador', pregunta: '¿Qué puerto?' });
  const id1 = eventos.at(-1).id;
  assert.equal(eventos.at(-1).type, 'pregunta');
  assert.equal(preguntas.lista().length, 1);
  assert.equal(preguntas.responder(id1, '   '), false, 'una respuesta vacía no cuenta');
  assert.equal(preguntas.responder(id1, ' 8080 '), true);
  assert.equal(await p1, '8080');
  assert.equal(preguntas.responder(id1, 'otra'), false, 'no se contesta dos veces');

  assert.equal(await preguntas.pedir({ pregunta: 'x' }, 20), null, 'sin respuesta = null');
  assert.equal(eventos.at(-1).motivo, 'tiempo');

  const p3 = preguntas.pedir({ pregunta: 'y' });
  preguntas.cancelarTodas();
  assert.equal(await p3, null);
  assert.equal(preguntas.hayPendientes(), false);
});

test('seguimiento: principal, delegación, permiso, pregunta y cierre', () => {
  const s = nuevoSeguimiento();
  s.evento({ type: 'turn', run: 'p', agent: 'orquestador', name: 'Orquestador · Codex' });
  s.evento({ type: 'item', run: 'p', item: { kind: 'command_execution', command: 'ls -la' } });
  assert.equal(s.vista()[0].paso, 'Ejecuta: ls -la');
  assert.equal(s.vista({ permisoPendiente: true })[0].estado, 'permiso', 'quien tiene el turno espera tu permiso');

  s.evento({ type: 'delegation', run: 'd1', parentRun: 'p', agent: 'revisor', name: 'Revisor', task: 'Revisa el login' });
  let v = Object.fromEntries(s.vista().map((a) => [a.run, a]));
  assert.equal(v.p.estado, 'esperando');
  assert.equal(v.d1.estado, 'trabajando');
  assert.equal(v.d1.parent, 'p');
  assert.equal(s.nombreActivo(), 'Revisor');

  s.evento({ type: 'pregunta', run: 'd1', pregunta: '¿Reviso también el registro?' });
  assert.equal(s.vista().find((a) => a.run === 'd1').estado, 'pregunta');
  s.evento({ type: 'pregunta-resuelta', run: 'd1', respuesta: 'sí' });
  assert.equal(s.vista().find((a) => a.run === 'd1').estado, 'trabajando');

  s.evento({ type: 'message', run: 'd1', sub: true, text: 'Todo bien' });
  s.evento({ type: 'delegation', run: 'd2', parentRun: 'p', agent: 'devops', name: 'DevOps', task: 'Mira el disco' });
  s.evento({ type: 'message', run: 'd2', sub: true, text: 'ERROR: sin permisos' });
  s.evento({ type: 'turn', run: 'p', agent: 'orquestador', name: 'Orquestador · Codex' });
  v = Object.fromEntries(s.vista().map((a) => [a.run, a]));
  assert.equal(v.d1.estado, 'terminado');
  assert.equal(v.d2.estado, 'fallo');
  assert.equal(v.p.estado, 'trabajando');

  s.cerrar('Detenido');
  assert.equal(s.vista().find((a) => a.run === 'p').estado, 'detenido');
  assert.equal(s.vista().find((a) => a.run === 'd1').estado, 'terminado', 'lo ya terminado no cambia');
  assert.equal(describirPaso({ kind: 'file_change', changes: ['update src/app.js'] }), 'Edita: src/app.js');
});

test('Telegram: solo vale tu chat privado y botones con id de permiso', () => {
  const id = '0b5c2d1e-1111-4a2b-9c3d-123456789abc';
  const yo = { id: 555, type: 'private' };
  const boton = (data, chat = yo, from = { id: 555 }) => ({ callback_query: { id: 'c1', data, from, message: { chat } } });
  assert.deepEqual(bot.interpretar(boton(`p1:${id}`), '555'), { accion: 'permiso', id, ok: true, callbackId: 'c1' });
  assert.equal(bot.interpretar(boton(`p0:${id}`), '555').ok, false);
  assert.equal(bot.interpretar(boton(`p1:${id}`, yo, { id: 999 }), '555').accion, 'ignorar', 'otra persona');
  assert.equal(bot.interpretar(boton(`p1:${id}`, { id: -100, type: 'group' }, { id: 555 }), '555').accion, 'ignorar', 'grupo');
  assert.equal(bot.interpretar(boton('p1:no-es-un-id'), '555').accion, 'ignorar');

  const resp = { message: { chat: yo, from: { id: 555 }, text: ' Usa SQLite ', reply_to_message: { message_id: 42 } } };
  assert.deepEqual(bot.interpretar(resp, '555'), { accion: 'respuesta', messageId: 42, texto: 'Usa SQLite' });
  assert.equal(bot.interpretar({ message: { chat: yo, from: { id: 555 }, text: 'hola' } }, '555').accion, 'ignorar', 'sin responder a un mensaje');

  assert.equal(bot.aprobarActivo({ telegramToken: 't', telegramChatId: '555' }), true);
  assert.equal(bot.aprobarActivo({ telegramToken: 't', telegramChatId: '-100123' }), false, 'grupo: sin botones');
  assert.equal(bot.aprobarActivo({ telegramToken: 't', telegramChatId: '555', telegramAprobar: false }), false);
});

test('Telegram: órdenes solo con la opción activa, de tu chat y recientes', () => {
  const ahora = Date.UTC(2026, 11, 15, 12, 0);
  const msg = (text, extra = {}) => ({ message: { message_id: 7, date: Math.floor(ahora / 1000) - 10, text,
    chat: { id: 555, type: 'private' }, from: { id: 555 }, ...extra } });
  const op = { tareas: true, desde: ahora - 3600_000, ahora };
  assert.deepEqual(bot.interpretar(msg('/tarea revisa el log'), '555', op), { accion: 'orden', comando: 'tarea', resto: 'revisa el log' });
  assert.deepEqual(bot.interpretar(msg('/estado@MiBot'), '555', op), { accion: 'orden', comando: 'estado', resto: '' });
  assert.deepEqual(bot.interpretar(msg('hola'), '555', op), { accion: 'orden', comando: 'ayuda', resto: '' });
  assert.equal(bot.interpretar(msg('/tarea x'), '555', { ...op, tareas: false }).accion, 'ignorar', 'apagado');
  assert.equal(bot.interpretar(msg('/tarea x', { from: { id: 999 } }), '555', op).accion, 'ignorar', 'otra persona');
  assert.equal(bot.interpretar(msg('/tarea x', { chat: { id: -100, type: 'group' } }), '555', op).accion, 'ignorar', 'grupo');
  assert.equal(bot.interpretar(msg('/tarea x', { date: Math.floor((ahora - bot.VIEJO_MS - 1000) / 1000) }), '555', op).accion, 'ignorar', 'viejo');
  assert.equal(bot.interpretar(msg('/tarea x'), '555', { ...op, desde: ahora }).accion, 'ignorar', 'de antes de activarlo');
  // Responder a una pregunta sigue funcionando igual.
  assert.equal(bot.interpretar(msg('sí', { reply_to_message: { message_id: 3 } }), '555', op).accion, 'respuesta');
});
