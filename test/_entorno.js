// Prepara un data/ y un workspace/ temporales ANTES de importar el servidor (config.js los lee al cargar).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
process.env.STUDIO_DATA_DIR = path.join(TMP, 'data');
process.env.STUDIO_WORKSPACE = path.join(TMP, 'workspace');
process.env.STUDIO_PASSWORD = 'clave-de-prueba-larga';
