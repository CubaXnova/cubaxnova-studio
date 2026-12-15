// Prueba de punta a punta del reparto de trabajo con un Codex de mentira:
// el principal delega, el subagente pregunta, tú contestas y el principal termina.
import { TMP } from './_entorno.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const falso = path.join(TMP, 'codex-falso.mjs');
fs.writeFileSync(falso, `#!/usr/bin/env node
let prompt = '';
process.stdin.on('data', (d) => { prompt += d; });
process.stdin.on('end', () => {
  const resume = process.argv.includes('resume');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  let hilo = 't-p'; let texto;
  if (prompt.includes('(subagente)')) { hilo = 't-s'; texto = 'Miré el login.\\n@preguntar: ¿Reviso también el registro?'; }
  else if (prompt.includes('Respuesta del usuario')) { hilo = 't-s'; texto = 'Revisado login y registro: ' + prompt.split('\\n')[1]; }
  else if (prompt.includes('Resultados de los subagentes')) texto = 'Listo: ' + (prompt.includes('registro') ? 'todo revisado' : 'falta algo');
  else texto = 'Voy a pedir ayuda.\\n@delegar revisor: revisa el login';
  if (!resume) out({ type: 'thread.started', thread_id: hilo });
  out({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: texto } });
});
`, { mode: 0o755 });
process.env.CODEX_BIN = falso;

const lib = await import('../server/library.js');
const { sendMessage } = await import('../server/codex.js');
const { nuevoSeguimiento } = await import('../server/agentes.js');

test('el principal delega, el subagente pregunta y sigue con tu respuesta', async () => {
  lib.toggle('agent', 'orquestador', true);
  lib.toggle('agent', 'revisor', true);
  const eventos = [];
  const seg = nuevoSeguimiento();
  const preguntas = [];
  await sendMessage({
    text: 'Revisa la seguridad',
    agentId: 'orquestador',
    emit: (ev) => { eventos.push(ev); seg.evento(ev); },
    preguntar: async (p) => { preguntas.push(p); seg.evento({ type: 'pregunta', ...p }); assert.equal(seg.vista().find((a) => a.run === 'd1').estado, 'pregunta'); return 'Sí, revisa el registro'; },
  });
  assert.equal(eventos.find((e) => e.type === 'error'), undefined, JSON.stringify(eventos.filter((e) => e.type === 'error')));
  assert.equal(preguntas.length, 1);
  assert.deepEqual([preguntas[0].run, preguntas[0].agent, preguntas[0].pregunta], ['d1', 'revisor', '¿Reviso también el registro?']);
  const sub = eventos.find((e) => e.type === 'message' && e.sub);
  assert.equal(sub.run, 'd1');
  assert.match(sub.text, /Revisado login y registro: Sí, revisa el registro/);
  assert.doesNotMatch(sub.text, /@preguntar/);
  assert.equal(eventos.filter((e) => e.type === 'message' && !e.sub).at(-1).text, 'Listo: todo revisado');
  assert.ok(eventos.some((e) => e.type === 'done'));
  seg.cerrar(null);
  assert.deepEqual(seg.vista().map((a) => [a.run, a.estado]), [['p', 'terminado'], ['d1', 'terminado']]);
});
