# Instrucciones para agentes que trabajan en ESTE repositorio

Proyecto: **CubaXnova Studio**, espacio de trabajo web de código abierto para trabajar con IA
(chat con Codex, agentes/subagentes, skills y terminal del servidor).

## Estructura
- `server/` — Node.js (ESM, sin TypeScript). `index.js` rutas y WebSockets, `codex.js` puente con Codex y subagentes,
  `library.js` agentes/skills, `terminal.js` terminal (node-pty), `auth.js` login.
- `public/` — interfaz en HTML/CSS/JS sin framework ni paso de compilación.
- `library/agents/*.md` y `library/skills/<id>/SKILL.md` — agentes y skills que trae el proyecto.
- `scripts/` — instalación aislada en VPS y utilidades.

## Conexiones de IA
- `provider` identifica el agente (Codex/Claude); `routeProfile` identifica la conexión (`native`/`freellmapi`). No mezclar ambas dimensiones.
- FreeLLMAPI es opcional y se configura solo en el servidor mediante `FREELLMAPI_URL` y `FREELLMAPI_API_KEY`; nunca enviar la clave al navegador.
- La conexión nativa es la predeterminada. No hacer fallback automático entre perfiles.

## Supervisión de tareas
- `server/agent-watchdog.js` supervisa los grupos de procesos de Codex y Claude; no relanzar automáticamente tareas que pueden editar archivos.
- `STUDIO_AGENT_IDLE_MS` (300000 por defecto) limita la ausencia de eventos JSON válidos; `STUDIO_AGENT_MAX_MS` (3600000) limita cada turno incluso si emite eventos. Ambos se configuran en el entorno del servidor.
- El monitor WebSocket muestra fase, ruta, modelo configurado, tiempo transcurrido y último evento visible; el modelo real de un router automático puede diferir.
- La cancelación escala de SIGTERM a SIGKILL tras cinco segundos si no termina el grupo. No cancela otras aplicaciones ni revierte archivos ya escritos.
- Mientras la IA espera tu permiso (modo "pregúntame antes"), la inactividad no corta la tarea; el límite total sí.
- Pruebas: `test/vigilante.test.js` (requiere Linux/macOS por los grupos de procesos POSIX).

## Reglas
- Español en la interfaz, comentarios y documentación.
- Sin dependencias nuevas salvo que sean imprescindibles; nada de pasos de build en el frontend.
- Seguridad primero: toda ruta nueva de `/api` va detrás de `requireAuth`; valida ids con `ID_RE`;
  nunca pases texto del usuario a un shell (`spawn` con lista de argumentos, sin `shell: true`).
- El servidor escucha en 127.0.0.1 por defecto. No cambiar eso.
- Nunca subas `.env`, `data/` ni `workspace/`.
- Comprueba con `node --check server/*.js` y arrancando `npm run dev` antes de dar algo por terminado.
- Commits en formato Conventional Commits.
- Pruebas: `npm test`. Si cambias `scripts/guardia/` (modo "pregúntame antes"), añade el caso a `test/permisos.test.js`.
- `/interno/permiso` es la única ruta fuera de `/api`: solo loopback, sin `X-Forwarded-For` y con el pase de `data/guardia.pase`.
