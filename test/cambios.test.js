import { TMP } from './_entorno.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const snap = await import('../server/snapshots.js');
const memoria = await import('../server/memoria.js');
const plantillas = await import('../server/plantillas.js');

const WS = path.join(TMP, 'workspace');
const escribir = (r, t) => { fs.mkdirSync(path.dirname(path.join(WS, r)), { recursive: true }); fs.writeFileSync(path.join(WS, r), t); };
const leer = (r) => fs.readFileSync(path.join(WS, r), 'utf8');
const existe = (r) => fs.existsSync(path.join(WS, r));

test('cambios por archivo: ver y deshacer uno', async () => {
  escribir('a.txt', 'uno\ndos\n');
  escribir('borrar.txt', 'adiós\n');
  escribir('ñandú/señal.txt', 'hola\n');
  await snap.before('preparar');

  // La "tarea": cambia a.txt, crea nuevo.txt, borra borrar.txt y toca un archivo con tildes.
  escribir('a.txt', 'uno\nDOS\ntres\n');
  escribir('nuevo.txt', 'nuevo\n');
  fs.rmSync(path.join(WS, 'borrar.txt'));
  escribir('ñandú/señal.txt', 'hola\nmundo\n');
  const foto = await snap.after('tarea de prueba');
  assert.ok(foto?.hash);

  const por = Object.fromEntries(foto.files.map((f) => [f.path, f]));
  assert.deepEqual(por['a.txt'], { status: 'M', path: 'a.txt', mas: 2, menos: 1 });
  assert.equal(por['nuevo.txt'].status, 'A');
  assert.equal(por['borrar.txt'].status, 'D');
  assert.equal(por['ñandú/señal.txt'].mas, 1, 'las rutas con tildes salen sin comillas');

  const d = await snap.diffArchivo(foto.hash, 'a.txt');
  assert.match(d.diff, /^\+DOS$/m);
  assert.match(d.diff, /^-dos$/m);
  assert.equal(d.binario, false);
  await assert.rejects(snap.diffArchivo(foto.hash, '../../etc/passwd'), /no lo cambió/);
  await assert.rejects(snap.diffArchivo('nohash', 'a.txt'), /no válida/);

  // Deshacer de uno en uno: cambiado, creado y borrado.
  await snap.deshacerArchivo(foto.hash, 'a.txt');
  assert.equal(leer('a.txt'), 'uno\ndos\n');
  assert.equal(leer('nuevo.txt'), 'nuevo\n', 'los demás archivos no se tocan');
  await snap.deshacerArchivo(foto.hash, 'nuevo.txt');
  assert.equal(existe('nuevo.txt'), false);
  await snap.deshacerArchivo(foto.hash, 'borrar.txt');
  assert.equal(leer('borrar.txt'), 'adiós\n');
  assert.equal(leer('ñandú/señal.txt'), 'hola\nmundo\n');

  // Ya no se puede deshacer entera (hubo cambios después) y el mensaje lo explica.
  await assert.rejects(snap.undo(foto.hash), /deshacer" en cada archivo/);

  // Con cambios a mano sin guardar en ese archivo, no lo toca.
  escribir('ñandú/señal.txt', 'a mano\n');
  await assert.rejects(snap.deshacerArchivo(foto.hash, 'ñandú/señal.txt'), /sin guardar/);
  assert.equal(leer('ñandú/señal.txt'), 'a mano\n');

  // Si otra tarea lo cambió después, tampoco.
  const otra = await snap.after('otra tarea');
  assert.ok(otra?.hash);
  await assert.rejects(snap.deshacerArchivo(foto.hash, 'ñandú/señal.txt'), /volvió a cambiar/);
});

test('memoria del proyecto', () => {
  assert.equal(memoria.bloque(), '', 'sin notas no se añade nada al prompt');
  memoria.guardar('- Commits en español\r\n- No toques config/');
  assert.equal(memoria.leer(), '- Commits en español\n- No toques config/');
  assert.match(memoria.bloque(), /# Memoria del proyecto[^\n]*\n- Commits en español\n- No toques config\//);
  assert.throws(() => memoria.guardar('x'.repeat(memoria.MAX + 1)), /demasiado larga/);
  memoria.guardar('   ');
  assert.equal(memoria.bloque(), '');
});

test('comandos rápidos', () => {
  const ids = plantillas.todas().map((p) => p.id);
  assert.ok(ids.includes('revisar'), 'trae ejemplos la primera vez');

  plantillas.guardar({ id: 'desplegar', nombre: 'Desplegar', texto: 'Prepara el despliegue de {texto} y no toques producción.' });
  assert.deepEqual(plantillas.expandir('/desplegar la rama nueva'), {
    id: 'desplegar', texto: 'Prepara el despliegue de la rama nueva y no toques producción.', agent: null,
  });
  // Sin {texto}, lo que escribas va detrás.
  plantillas.guardar({ id: 'tests', nombre: 'Pruebas', agent: 'revisor', texto: 'Corre las pruebas.' });
  assert.deepEqual(plantillas.expandir('/tests solo api'), { id: 'tests', texto: 'Corre las pruebas.\n\nsolo api', agent: 'revisor' });
  assert.equal(plantillas.expandir('/tests').texto, 'Corre las pruebas.');

  assert.equal(plantillas.expandir('hola /desplegar'), null, 'solo al principio');
  assert.equal(plantillas.expandir('/noexiste algo'), null);
  assert.equal(plantillas.expandir('/etc/passwd'), null);

  assert.throws(() => plantillas.guardar({ id: 'Mal Id', texto: 'x' }), /comando/i);
  assert.throws(() => plantillas.guardar({ id: 'vacio', texto: '  ' }));
  assert.throws(() => plantillas.guardar({ id: 'desplegar', texto: 'otra' }), /Ya existe/);
  assert.throws(() => plantillas.guardar({ antes: 'tests', id: 'desplegar', texto: 'otra' }), /Ya existe/);
  assert.equal(plantillas.expandir('/desplegar $& y $1').texto, 'Prepara el despliegue de $& y $1 y no toques producción.');

  // Renombrar con "antes".
  plantillas.guardar({ antes: 'desplegar', id: 'subir', nombre: 'Subir', texto: 'Sube {texto}' });
  assert.equal(plantillas.expandir('/desplegar x'), null);
  assert.equal(plantillas.expandir('/subir x').texto, 'Sube x');

  plantillas.borrar('subir');
  assert.equal(plantillas.expandir('/subir x'), null);
  const enDisco = JSON.parse(fs.readFileSync(path.join(TMP, 'data', 'plantillas.json'), 'utf8'));
  assert.ok(!enDisco.some((p) => p.id === 'subir'));
});

test('buscar en los chats: sin tildes ni mayúsculas, con el trozo y el mensaje', async () => {
  const { buscarChats, plano } = await import('../server/buscar.js');
  assert.equal(plano('Canción ÑANDÚ'), 'cancion nandu');
  assert.equal(plano('Canción').length, 'Canción'.length);
  const dir = path.join(TMP, 'data', 'chats');
  fs.mkdirSync(dir, { recursive: true });
  const id1 = '11111111-1111-1111-1111-111111111111';
  const id2 = '22222222-2222-2222-2222-222222222222';
  fs.writeFileSync(path.join(dir, `${id1}.json`), JSON.stringify({ id: id1, title: 'Arreglar el login', updated: 1,
    messages: [{ role: 'user', text: 'Mira la canción del menú' }, { role: 'snapshot', hash: 'x' }, { role: 'assistant', text: 'La CANCION ya suena en el menú' }] }));
  fs.writeFileSync(path.join(dir, `${id2}.json`), JSON.stringify({ id: id2, title: 'Otro', updated: 2, messages: [{ role: 'user', text: 'nada que ver' }] }));
  fs.writeFileSync(path.join(dir, 'roto.json'), '{no es json');
  const r = buscarChats('cancion');
  assert.equal(r.length, 1);
  assert.equal(r[0].chatId, id1);
  assert.deepEqual(r[0].hits.map((h) => h.i), [0, 2]);
  assert.match(r[0].hits[0].fragmento, /canción del menú/);
  assert.equal(buscarChats('LOGIN')[0].hits.length, 0, 'sale por el título');
  assert.deepEqual(buscarChats('no existe esto'), []);
  assert.throws(() => buscarChats('a'), /2 letras/);
});
