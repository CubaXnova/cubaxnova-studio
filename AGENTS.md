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

## Panel En vivo, preguntas y Telegram
- `server/agentes.js` sigue cada tarea por agente. Cada ejecución lleva una clave `run` (`p` el principal, `d1`, `d2`… cada delegación) en los eventos `turn`, `item`, `delegation` y `message`; respétala si cambias `codex.js`.
- `server/preguntas.js`: protocolo `@preguntar: <pregunta>`. Espera 30 min, máximo 3 por agente y tarea; si no hay respuesta el agente sigue con lo más prudente.
- El servidor manda el evento `panel` (como mucho una vez por segundo) con la tarea activa, la cola, las recientes (`data/recientes.json`) y `necesitan`.
- `server/telegram-bot.js`: botones de permiso (`p1:<id>` / `p0:<id>`) y respuestas a preguntas. Solo se acepta tu chat privado (`chat.type === 'private'` y `from.id` igual al chat guardado). Solo hace `getUpdates` mientras hay algo pendiente.
- Tareas desde Telegram: `interpretar()` devuelve `{ accion: 'orden' }` solo con `telegramTareas` activo, de tu chat privado y con
  `message.date` reciente y posterior a `telegramTareasDesde`. `ordenTelegram()` en index.js encola con `origen: 'telegram'`, que fuerza la guardia.
- Pruebas: `test/panel.test.js` y `test/flujo.test.js` (un Codex de mentira que delega y pregunta).

## Rutinas
- `server/rutinas.js`: rutinas por horario (temporizador interno cada 30 s, zona `zonaHoraria` de settings.json), webhook y CI de GitHub.
  Se guardan en `data/rutinas.json` (permisos 600, lleva las claves). La web nunca recibe la clave salvo al crearla o regenerarla.
- Al dispararse llaman a `enqueue(msg, rutina)` en index.js. Lo que llega del navegador nunca trae `rutina`.
- Límites: `maxDia` por rutina, `MAX_DIA_TOTAL` (40), no repetir si sigue en cola, pausa global. Mientras corre una tarea de rutina,
  `permisos.forzarGuardia(true)` deja "pregúntame antes" activo; se apaga en el `finally` de `runJob`.
- De GitHub solo se pasan campos con forma conocida (repo, rama, commit, flujo, enlace a github.com). Lo que llega de un webhook va marcado como datos.
- Cadenas (`tipo: 'cadena'`, `tras: { id, cuando }`): `alTerminar(rutina, { ok, respuesta })` se llama desde el `finally` de `runJob`.
  La profundidad viaja en `msg.rutina.profundidad`; `MAX_CADENA` (5) corta las cadenas largas y `guardarRutina` rechaza los círculos.
- Pruebas: `test/rutinas.test.js`.

## Cambios por archivo, comandos rápidos y memoria
- `server/snapshots.js`: `archivosDe(hash)` da estado y `+/-` de cada archivo (sin renombres); `diffArchivo` y `deshacerArchivo`
  solo aceptan rutas que cambió esa foto. `deshacerArchivo` se niega si el archivo cambió después o tiene cambios sin guardar, y deja un commit `Studio: deshacer …`.
- `server/plantillas.js`: comandos `/id` en `data/plantillas.json`; `expandir()` solo actúa si el mensaje empieza por `/`. La web expande antes de enviar.
- `server/memoria.js`: `data/memoria.md` (permisos 600). `bloque()` se añade en `principalPrompt` y `subagentPrompt` de `codex.js`.
- `server/buscar.js`: `GET /api/buscar?q=` lee los chats del disco (sin índice, máx. 500 chats y 40 resultados).
- Pruebas: `test/cambios.test.js`.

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
- Fuera de `/api` solo hay dos rutas: `/interno/permiso` (solo loopback, sin `X-Forwarded-For` y con el pase de `data/guardia.pase`)
  y `/gancho/:id` (webhooks de rutinas: firma HMAC de GitHub o `Bearer` con la clave de la rutina). No añadas más.
