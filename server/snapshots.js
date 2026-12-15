// "Fotos" del directorio de trabajo con git, para poder DESHACER lo que hizo una tarea.
//   antes de la tarea: se guardan los cambios que hubiera (hechos a mano o desde la terminal)
//   después:           commit "Studio: <tarea>"  -> ese commit es el que se puede deshacer
// Solo se puede deshacer la ÚLTIMA tarea (si hubo cambios después, git podría mezclar cosas).
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from './config.js';

const run = promisify(execFile);
const git = async (...args) => (await run('git', ['-C', config.workspaceDir, '-c', 'user.name=CubaXnova Studio',
  '-c', 'user.email=studio@localhost', '-c', 'core.quotepath=false', ...args], { maxBuffer: 20 << 20, timeout: 120000, killSignal: 'SIGTERM' })).stdout.trim();

async function ensureRepo() {
  if (!fs.existsSync(path.join(config.workspaceDir, '.git'))) await git('init', '-q');
}
const clean = (t) => String(t || '').replace(/\s+/g, ' ').slice(0, 72);

async function commitAll(message) {
  await git('add', '-A');
  // Se mira lo que quedó PREPARADO, no `status`: un proyecto anidado con cambios sin guardar sale en `status`
  // pero no se puede guardar desde aquí, y antes eso hacía fallar el commit (y la tarea se quedaba sin foto).
  const pending = await git('diff', '--cached', '--name-only');
  if (!pending) return null;
  await git('commit', '-q', '--no-verify', '-m', message);
  return git('rev-parse', 'HEAD');
}

export async function before(title) {
  try { await ensureRepo(); await commitAll(`Cambios manuales (antes de: ${clean(title)})`); } catch (e) { console.warn('snapshot antes:', e.message); }
}

// Proyectos con su propio .git dentro del workspace (p. ej. un repo clonado). Git solo guarda su "puntero", no sus
// archivos, así que Deshacer NO revierte lo que cambie dentro de ellos. Se listan para avisar en la interfaz.
export async function nestedRepos() {
  const out = await git('ls-files', '-s');
  return out.split('\n').filter((l) => l.startsWith('160000 ')).map((l) => l.split('\t').pop());
}
async function dirtyNested() {
  const dirty = [];
  for (const rel of await nestedRepos()) {
    try {
      const st = (await run('git', ['-C', path.join(config.workspaceDir, rel), 'status', '--porcelain'])).stdout.trim();
      if (st) dirty.push(rel);
    } catch { /* no es un repo válido */ }
  }
  return dirty;
}

/** Devuelve { hash, files: [...], nested: [...] } o null si la tarea no cambió nada. */
export async function after(title) {
  try {
    const hash = await commitAll(`Studio: ${clean(title)}`);
    const nested = await dirtyNested().catch(() => []);
    if (!hash) return nested.length ? { hash: null, files: [], nested } : null;
    return { hash, files: await archivosDe(hash), nested };
  } catch (e) {
    console.warn('snapshot después:', e.message);
    return null;
  }
}

const HASH_RE = /^[0-9a-f]{40}$/;
/** Archivos de una foto con su estado y sus líneas añadidas/quitadas (sin renombres: un renombre sale como borrado + nuevo). */
export async function archivosDe(hash) {
  const estado = await git('show', '--no-renames', '--name-status', '--format=', hash);
  const lineas = await git('show', '--no-renames', '--numstat', '--format=', hash);
  const num = new Map();
  for (const l of lineas.split('\n').filter(Boolean)) {
    const [mas, menos, ...p] = l.split('\t');
    num.set(p.join('\t'), { mas: mas === '-' ? null : Number(mas), menos: menos === '-' ? null : Number(menos) });
  }
  return estado.split('\n').filter(Boolean).map((l) => {
    const [st, ...rest] = l.split('\t');
    const ruta = rest[rest.length - 1];
    return { status: st[0], path: ruta, ...(num.get(ruta) || { mas: null, menos: null }) };
  });
}

/** Comprueba que el archivo es uno de los que cambió esa tarea (así no se puede pedir cualquier ruta). */
async function archivoDeLaFoto(hash, ruta) {
  if (!HASH_RE.test(hash || '')) throw new Error('Foto no válida');
  const f = (await archivosDe(hash)).find((x) => x.path === ruta);
  if (!f) throw new Error('Ese archivo no lo cambió esta tarea');
  return f;
}

/** Lo que cambió en un archivo (formato diff). Recortado a 200 KB. */
export async function diffArchivo(hash, ruta) {
  const f = await archivoDeLaFoto(hash, ruta);
  const texto = await git('show', '--no-renames', '--format=', '--no-color', hash, '--', ruta);
  const max = 200_000;
  return { ...f, diff: texto.length > max ? `${texto.slice(0, max)}\n… (recortado)` : texto, binario: /^Binary files /m.test(texto) };
}

/**
 * Deshace solo un archivo de una tarea: lo deja como estaba antes (o lo borra si la tarea lo creó).
 * Se niega si después alguien (tú, la terminal u otra tarea) volvió a tocar ese archivo, para no perder nada.
 * Queda guardado como una foto nueva "Studio: deshacer …".
 */
export async function deshacerArchivo(hash, ruta) {
  const f = await archivoDeLaFoto(hash, ruta);
  await ensureRepo();
  if ((await nestedRepos()).some((n) => ruta === n || ruta.startsWith(`${n}/`))) throw new Error('Ese archivo está dentro de un proyecto con su propio git: deshazlo con git dentro de él.');
  if (await git('log', '--format=%H', `${hash}..HEAD`, '--', ruta)) throw new Error('Después de esta tarea ese archivo volvió a cambiar. Para no perder esos cambios, no lo deshago.');
  if (await git('status', '--porcelain', '--', ruta)) throw new Error('Ese archivo tiene cambios sin guardar (hechos a mano o en la terminal). Para no perderlos, no lo deshago.');
  const padre = await git('rev-parse', '--verify', '-q', `${hash}^`).catch(() => '');
  if (f.status === 'A' || !padre) await git('rm', '-q', '--', ruta);
  else await git('checkout', padre, '--', ruta);
  await git('commit', '-q', '--no-verify', '-m', `Studio: deshacer ${clean(ruta)} (${hash.slice(0, 7)})`, '--', ruta);
  return true;
}

export async function undo(hash) {
  if (!HASH_RE.test(hash || '')) throw new Error('Foto no válida');
  await ensureRepo();
  if (await git('status', '--porcelain', '--ignore-submodules=dirty')) throw new Error('Hay cambios nuevos en los archivos desde esa tarea (hechos a mano o en la terminal). Para no perderlos, no deshago automáticamente.');
  const head = await git('rev-parse', 'HEAD');
  if (head !== hash) throw new Error('Después de esta tarea se guardaron otros cambios (otra tarea o un archivo deshecho). Solo se puede deshacer entera la última; usa "deshacer" en cada archivo.');
  await git('revert', '--no-edit', hash);
  return true;
}
