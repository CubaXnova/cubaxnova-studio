import { TMP } from './_entorno.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const { config, safeEnv } = await import('../server/config.js');
const auth = await import('../server/auth.js');
const lib = await import('../server/library.js');
const { listChats, codexEnv } = await import('../server/codex.js');
const { claudeEnv } = await import('../server/claude.js');
const snaps = await import('../server/snapshots.js');

test('la contraseña de la web no llega a la IA ni a la terminal', () => {
  assert.equal(safeEnv().STUDIO_PASSWORD, undefined);
  assert.equal(codexEnv().STUDIO_PASSWORD, undefined);
  assert.equal(claudeEnv().STUDIO_PASSWORD, undefined);
  assert.equal(codexEnv().HOME, config.agentHome);
});

function fakeRes() {
  const r = { code: 200, headers: {}, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}
const req = (password, ip) => ({ body: { password }, ip, socket: { remoteAddress: '127.0.0.1' }, headers: {} });

test('login: correcto da cookie y el bloqueo es por IP real, no global', () => {
  for (let i = 0; i < 5; i++) auth.login(req('mala', '203.0.113.1'), fakeRes());
  assert.equal((() => { const r = fakeRes(); auth.login(req('mala', '203.0.113.1'), r); return r.code; })(), 429);
  const ok = fakeRes();
  auth.login(req('clave-de-prueba-larga', '198.51.100.7'), ok); // otra IP no queda bloqueada
  assert.equal(ok.code, 200);
  assert.match(ok.headers['Set-Cookie'], /studio_session=[0-9a-f]{64}; HttpOnly; SameSite=Strict/);
});

test('un chat dañado no rompe la lista', () => {
  const dir = path.join(config.dataDir, 'chats');
  fs.writeFileSync(path.join(dir, 'roto.json'), '{ esto no es json');
  fs.writeFileSync(path.join(dir, '11111111-1111-1111-1111-111111111111.json'), JSON.stringify({ id: '11111111-1111-1111-1111-111111111111', title: 'bien', updated: 1 }));
  const chats = listChats();
  assert.equal(chats.length, 1);
  assert.equal(chats[0].title, 'bien');
});

test('una carpeta real con el nombre de una skill no impide arrancar', () => {
  const id = lib.listSkills()[0].id;
  const real = path.join(config.agentHome, '.agents', 'skills', id);
  fs.rmSync(real, { force: true, recursive: true });
  fs.mkdirSync(real);
  assert.doesNotThrow(() => lib.syncSkills());
  assert.equal(fs.lstatSync(real).isSymbolicLink(), false);
});

test('fotos: deshacer la última tarea y avisar de proyectos con su propio git', async () => {
  const ws = config.workspaceDir;
  await snaps.before('inicio');
  fs.writeFileSync(path.join(ws, 'a.txt'), 'uno');
  const s1 = await snaps.after('tarea 1');
  assert.ok(s1.hash);
  assert.deepEqual(s1.files.map((f) => f.path), ['a.txt']);
  await snaps.undo(s1.hash);
  assert.equal(fs.existsSync(path.join(ws, 'a.txt')), false);

  // Proyecto clonado dentro del workspace
  const sub = path.join(ws, 'proyecto');
  fs.mkdirSync(sub);
  const g = (...a) => execFileSync('git', ['-C', sub, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
  g('init', '-q'); fs.writeFileSync(path.join(sub, 'x'), '1'); g('add', '.'); g('commit', '-qm', 'x');
  await snaps.before('tarea 2');
  fs.writeFileSync(path.join(sub, 'x'), '2');
  const s2 = await snaps.after('tarea 2');
  assert.deepEqual(s2.nested, ['proyecto']);
  assert.ok(TMP);
});

test('fotos: un proyecto anidado con cambios no deja la tarea sin foto', async () => {
  const ws = config.workspaceDir;
  await snaps.before('tarea 3');
  fs.writeFileSync(path.join(ws, 'b.txt'), 'dos'); // cambio normal, con el proyecto anidado aún modificado
  const s3 = await snaps.after('tarea 3');
  assert.ok(s3.hash, 'debe haber foto');
  assert.deepEqual(s3.files.map((f) => f.path), ['b.txt']);
  await snaps.undo(s3.hash); // el proyecto anidado modificado no bloquea Deshacer
  assert.equal(fs.existsSync(path.join(ws, 'b.txt')), false);
});
