// Memoria del proyecto: notas tuyas que cada agente lee al empezar (convenciones, decisiones, qué no tocar).
// Vive en data/memoria.md, fuera del directorio de trabajo, así que los cambios de la IA
// y "Deshacer" no la tocan. La editas desde Studio (Chats → Memoria del proyecto).
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const FILE = path.join(config.dataDir, 'memoria.md');
export const MAX = 8000;

export function leer() {
  try { return fs.readFileSync(FILE, 'utf8').slice(0, MAX); } catch { return ''; }
}

export function guardar(texto) {
  const t = String(texto ?? '').replace(/\r\n/g, '\n');
  if (t.length > MAX) throw new Error(`La memoria es demasiado larga (máx. ${MAX} caracteres)`);
  fs.writeFileSync(FILE, t, { mode: 0o600 });
  return { texto: t, max: MAX };
}

/** Bloque que se añade a las instrucciones de cada agente. Vacío si no hay memoria. */
export function bloque() {
  const t = leer().trim();
  return t ? `\n# Memoria del proyecto (notas del usuario: síguelas)\n${t}\n` : '';
}
