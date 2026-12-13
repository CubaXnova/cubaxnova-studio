import { TMP } from './_entorno.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';

const permisos = await import('../server/permisos.js');
const { config } = await import('../server/config.js');
const G = permisos.GUARDIA_DIR;

// Pregunta al guardia qué haría, sin ejecutar nada.
const decide = (cmd, args, cwd = config.workspaceDir) => new Promise((resolve) => {
  execFile(path.join(G, cmd), args, { cwd, env: { ...process.env, STUDIO_GUARDIA_DECIDIR: '1', STUDIO_GUARDIA_WORKSPACE: config.workspaceDir } },
    (err, out) => resolve(String(out).trim()));
});

test('guardia: decide qué preguntar', async () => {
  fs.mkdirSync(path.join(config.workspaceDir, 'sub'), { recursive: true });
  const casos = [
    ['git', ['status'], 'directo'], ['git', ['commit', '-m', 'x'], 'directo'], ['git', ['push'], 'preguntar'],
    ['git', ['-C', 'x', 'push', 'origin', 'main'], 'preguntar'], ['git', ['reset', '--hard'], 'preguntar'],
    ['git', ['clean', '-fd'], 'preguntar'], ['git', ['clean', '-n'], 'directo'], ['git', ['checkout', '.'], 'preguntar'],
    ['rm', ['a.txt'], 'directo'], ['rm', ['-rf', 'sub'], 'directo'], ['rm', ['-rf', '.'], 'preguntar'],
    ['rm', ['-r', '/opt/otro-proyecto'], 'preguntar'], ['rm', ['-rf', 'sub/../..'], 'preguntar'],
    ['ssh', ['servidor'], 'preguntar'], ['mysql', ['-e', 'select 1'], 'preguntar'], ['crontab', ['-l'], 'preguntar'],
  ];
  for (const [cmd, args, esperado] of casos) assert.equal(await decide(cmd, args), esperado, `${cmd} ${args.join(' ')}`);
});

test('pedir / resolver / tiempo agotado / detener', async () => {
  const eventos = [];
  permisos.alAvisar((ev) => eventos.push(ev));
  const p1 = permisos.pedir({ cmd: 'git push', cwd: '/w' });
  const id1 = eventos.at(-1).id;
  assert.equal(permisos.listaPendientes().length, 1);
  assert.equal(permisos.resolver(id1, true), true);
  assert.equal(await p1, true);
  assert.equal(permisos.resolver(id1, true), false, 'no se puede contestar dos veces');

  assert.equal(await permisos.pedir({ cmd: 'ssh x' }, 30), false, 'sin respuesta = no');
  assert.equal(eventos.at(-1).motivo, 'tiempo');

  const p3 = permisos.pedir({ cmd: 'rm -rf /opt' });
  permisos.cancelarTodos();
  assert.equal(await p3, false);
  assert.equal(permisos.listaPendientes().length, 0);
});

test('entorno: con el modo activo la IA lleva los guardias; apagado, no', () => {
  const settings = path.join(config.dataDir, 'settings.json');
  fs.rmSync(settings, { force: true });
  assert.ok(permisos.entornoGuardia('/usr/bin').PATH.startsWith(`${G}:`), 'activo por defecto');
  assert.equal(fs.statSync(path.join(config.dataDir, 'guardia.pase')).mode & 0o777, 0o600);
  fs.writeFileSync(settings, JSON.stringify({ askBefore: false }));
  assert.deepEqual(permisos.entornoGuardia('/usr/bin'), {});
  fs.rmSync(settings);
});

test('de punta a punta: el comando solo se ejecuta si dices que sí', async () => {
  // Un "ssh" de mentira que solo escribe un archivo, para ver si llegó a ejecutarse.
  const fake = path.join(TMP, 'bin');
  fs.mkdirSync(fake, { recursive: true });
  const marca = path.join(TMP, 'ssh-ejecutado');
  fs.writeFileSync(path.join(fake, 'ssh'), `#!/bin/sh\necho "$@" > "${marca}"\n`, { mode: 0o755 });

  let respuesta = true;
  permisos.alAvisar((ev) => { if (ev.type === 'permiso') setTimeout(() => permisos.resolver(ev.id, respuesta), 20); });
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      if (!permisos.paseValido(req.headers['x-studio-pase'])) { res.writeHead(403); return res.end('{}'); }
      const ok = await permisos.pedir(JSON.parse(body));
      res.end(JSON.stringify({ ok }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const env = {
    ...process.env,
    ...permisos.entornoGuardia(`${fake}:${process.env.PATH}`),
    STUDIO_GUARDIA_URL: `http://127.0.0.1:${server.address().port}/interno/permiso`,
  };
  const run = () => new Promise((resolve) => execFile(path.join(G, 'ssh'), ['servidor', 'uptime'], { env, cwd: config.workspaceDir }, (err) => resolve(err ? err.code : 0)));

  assert.equal(await run(), 0);
  assert.equal(fs.readFileSync(marca, 'utf8').trim(), 'servidor uptime');
  fs.rmSync(marca);

  respuesta = false;
  assert.equal(await run(), 126);
  assert.equal(fs.existsSync(marca), false, 'con un no, el comando real no se ejecuta');

  // Pase incorrecto: Studio rechaza y el guardia no ejecuta.
  fs.writeFileSync(env.STUDIO_GUARDIA_PASE + '.malo', 'x'.repeat(64));
  const envMalo = { ...env, STUDIO_GUARDIA_PASE: env.STUDIO_GUARDIA_PASE + '.malo' };
  const codigo = await new Promise((resolve) => execFile(path.join(G, 'ssh'), ['x'], { env: envMalo }, (err) => resolve(err ? err.code : 0)));
  assert.equal(codigo, 126);
  server.close();
});
