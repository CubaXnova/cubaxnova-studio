// Comandos rápidos: escribes /revisar en el chat y se rellena una instrucción guardada (con su agente, si tiene).
// {texto} se cambia por lo que escribas detrás del comando. Se guardan en data/plantillas.json.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const FILE = path.join(config.dataDir, 'plantillas.json');
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;
const AGENTE_RE = /^[\w.-]{1,80}$/;
export const MAX = 40;

// Las que vienen de ejemplo: puedes cambiarlas o borrarlas.
const EJEMPLOS = [
  { id: 'revisar', nombre: 'Revisar cambios', agent: 'revisor',
    texto: 'Revisa los últimos cambios del proyecto (git log y git diff). Dime fallos, riesgos de seguridad y qué mejorarías, por orden de importancia. {texto}' },
  { id: 'explicar', nombre: 'Explicar código', agent: null,
    texto: 'Explícame de forma sencilla qué hace esto y cómo encaja en el proyecto: {texto}' },
  { id: 'pruebas', nombre: 'Escribir pruebas', agent: null,
    texto: 'Escribe pruebas para {texto}. Usa el sistema de pruebas que ya tenga el proyecto y ejecútalas al terminar.' },
];

function cargar() {
  try {
    const l = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (Array.isArray(l)) return l;
  } catch { /* primera vez */ }
  return EJEMPLOS.map((e) => ({ ...e }));
}
let lista = cargar();
const guardarArchivo = () => fs.writeFileSync(FILE, JSON.stringify(lista, null, 1), { mode: 0o600 });

export const todas = () => lista.map((p) => ({ ...p }));

export function guardar(b = {}) {
  const id = String(b.id || '').trim().replace(/^\//, '').toLowerCase();
  if (!ID_RE.test(id)) throw new Error('El comando solo puede llevar letras minúsculas, números y guiones (p. ej. revisar)');
  const texto = String(b.texto ?? '').trim();
  if (!texto) throw new Error('Falta la instrucción');
  if (texto.length > 4000) throw new Error('La instrucción es demasiado larga (máx. 4000)');
  const p = {
    id,
    nombre: String(b.nombre ?? '').trim().slice(0, 60) || id,
    agent: b.agent && AGENTE_RE.test(String(b.agent)) ? String(b.agent) : null,
    texto,
  };
  const antes = b.antes ? String(b.antes) : null;
  if (id !== antes && lista.some((x) => x.id === id)) throw new Error(`Ya existe el comando /${id}`);
  const i = antes ? lista.findIndex((x) => x.id === antes) : -1;
  if (antes && i < 0) throw new Error('Ese comando ya no existe');
  if (i >= 0) lista[i] = p;
  else {
    if (lista.length >= MAX) throw new Error(`Máximo ${MAX} comandos`);
    lista.push(p);
  }
  guardarArchivo();
  return p;
}

export function borrar(id) {
  const antes = lista.length;
  lista = lista.filter((p) => p.id !== id);
  if (lista.length === antes) throw new Error('Ese comando no existe');
  guardarArchivo();
}

/**
 * "/revisar el login" -> { texto, agent, id } con la instrucción rellenada, o null si no es un comando conocido.
 * Si la plantilla no tiene {texto}, lo escrito detrás se añade al final.
 */
export function expandir(entrada) {
  const m = /^\/([a-z0-9][a-z0-9-]{0,29})(?:\s+([\s\S]*))?$/i.exec(String(entrada || '').trim());
  if (!m) return null;
  const p = lista.find((x) => x.id === m[1].toLowerCase());
  if (!p) return null;
  const resto = (m[2] || '').trim();
  const texto = p.texto.includes('{texto}')
    ? p.texto.replaceAll('{texto}', () => resto).replace(/[ \t]+$/gm, '').trim()
    : `${p.texto}${resto ? `\n\n${resto}` : ''}`;
  return { id: p.id, texto, agent: p.agent };
}
