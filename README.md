# CubaXnova Studio

Espacio de trabajo **de código abierto** para trabajar con inteligencia artificial de forma cómoda, con todo en un solo lugar:

| Panel | Qué hace |
|---|---|
| **Chat** | Hablas con un agente principal conectado a **Codex** (OpenAI). El agente lee, escribe código y ejecuta comandos en tu carpeta de trabajo. |
| **Agentes y Skills** | Activas, desactivas, creas o borras **agentes**, **subagentes** y **skills** con un interruptor. Puedes importar skills de código abierto desde GitHub. |
| **Terminal** | Terminal real de tu servidor (VPS) en el navegador. Sobrevive a desconexiones: ideal desde el móvil. |

| **Archivos** | Galería del directorio de trabajo: carpetas, miniaturas de imágenes, abrir y descargar. |

Además:
- **Cola de tareas**: si Codex está ocupado, lo que envíes queda en fila y se hace después (sobrevive a reinicios). Ideal para dejar trabajo de noche.
- **👥 Equipos de agentes** listos (Web, Laravel/PHP, App móvil) y **importador de agentes** de colecciones abiertas (VoltAgent, wshobson…), con buscador.
- **👀 Verificación visual**: la skill `verificar-web` saca capturas en móvil y PC (Playwright) para que la IA vea y corrija sus diseños. Navegador propio: `sudo bash scripts/instalar-navegador.sh`.
- **🧠 Dos cerebros**: Codex (OpenAI) o **Claude Code** (Anthropic), se cambia con un toque. Claude usa el Claude Code instalado en el servidor (`npm run claude-login` para darle sesión a Studio).
- **↶ Deshacer**: antes y después de cada tarea se guarda una "foto" del workspace con git; un botón deshace los cambios de la última tarea, y puedes **ver los cambios de cada archivo y deshacer solo uno** (ver abajo).
- **App en el móvil (PWA)**: se instala desde Chrome con *Añadir a pantalla de inicio*.
- **📎 Adjuntar imágenes y archivos** (o pegar una captura): las imágenes se le pasan a Codex para que las vea.
- **🎤 Dictar por voz** (si el navegador lo permite) y **🔊 escuchar** las respuestas: a mano, siempre (interruptor) o cuando escribes "léemelo".
- **🔔 Avisos de la app en el móvil** (Web Push) cuando termina o falla un trabajo, aunque la app esté cerrada.
- **Avisos por Telegram** al terminar o fallar cada tarea (se configura en *Chats → Avisos por Telegram*).
- Las tareas **siguen en el servidor** aunque cierres la página o se corte la conexión.
- **📡 Panel En vivo**: qué agente trabaja en qué tarea, su estado y su último paso, y la bandeja **Te necesitan** (ver abajo).
- **⏰ Rutinas**: agentes que arrancan solos por horario, cuando otro servicio los llama (webhook), cuando falla el CI de GitHub o detrás de otra rutina (ver abajo).
- **📱 Tareas desde Telegram** (`/tarea`, `/estado`) y **🔍 buscar en todos los chats**.
- **⚡ Comandos rápidos** (`/revisar`, `/pruebas`…) y **🧠 Memoria del proyecto**: notas que todos los agentes leen al empezar (ver abajo).

En el ordenador ves los paneles a la vez; en el móvil cambias entre ellos con la barra de abajo.

## 🛑 Modo "pregúntame antes"

Viene **activado**. Antes de un comando peligroso, la IA (Codex o Claude) se para y te pregunta en el chat; tú pulsas **Permitir** o **No**. Te avisa al móvil y por Telegram si los tienes configurados. Si no contestas en 15 minutos, el comando **no** se ejecuta.

Pregunta antes de:
- `git push`, `git reset --hard`, `git clean`, `git checkout .`, borrar ramas;
- borrar carpetas (`rm -r`) **fuera** del directorio de trabajo (dentro no pregunta: ↶ Deshacer lo recupera);
- salir a otras máquinas: `ssh`, `scp`, `rsync`, `sftp`;
- bases de datos: `mysql`, `mariadb`, `psql`, `redis-cli`, `mongosh`;
- `crontab` y `systemctl`.

Se apaga en **Chats → 🛑 Pregúntame antes**. Es un cinturón de seguridad contra errores de la IA, no un muro: el muro es el aislamiento de systemd (ver *Seguridad*). Funciona con `CODEX_SANDBOX=danger-full-access` (lo normal en el VPS); con la caja propia de Codex la red está cortada y esos comandos simplemente se rechazan.

Cómo está hecho: `scripts/guardia/` tiene un "guardia" con el nombre de cada comando vigilado, que va delante en el PATH de la IA (no en tu terminal). Si el comando es peligroso, pregunta a Studio por `/interno/permiso` (solo desde el propio servidor y con un pase secreto en `data/guardia.pase`).

## 📡 Panel En vivo y "Te necesitan"

La pestaña **En vivo** (la primera del panel izquierdo, y en la barra de abajo del móvil) enseña:

- **Te necesitan**: permisos pendientes, preguntas de los agentes y tareas que fallaron. Contestas ahí mismo. El número sale en la pestaña, en la barra del móvil y en el título de la página.
- **Trabajando ahora**: la tarea en marcha y cada agente (el principal y los subagentes a los que delegó) con su estado: trabajando, espera a sus ayudantes, espera tu permiso, espera tu respuesta, terminado o falló. Debajo, su tarea y su último paso (el comando que ejecuta, el archivo que edita…).
- **Últimas tareas**: las 15 últimas, con quién trabajó en cada una. Se guardan en `data/recientes.json`.

### Los agentes pueden preguntarte

Si un agente necesita una decisión tuya, escribe `@preguntar: <pregunta>`. La tarea se pausa, la pregunta te llega al chat, a **Te necesitan**, al móvil y a Telegram, y el agente sigue con tu respuesta en el mismo hilo. Si no contestas en 30 minutos, sigue con la opción más prudente y explica qué decidió. Como mucho 3 preguntas por agente y tarea. **Detener** cierra la pregunta y para la tarea.

### Contestar desde Telegram

Con Telegram configurado, los permisos llegan con botones **✅ Permitir / ❌ No**, y las preguntas se contestan **respondiendo al mensaje** del bot. Solo vale tu chat privado con el bot (si el chat guardado es un grupo, los avisos llegan sin botones). El bot solo escucha mientras hay algo esperándote. Se apaga en *Chats → Avisos por Telegram*.

## ⏰ Rutinas: agentes que arrancan solos

En la pestaña **Rutinas** cada rutina une **cuándo arranca**, **un agente** y **una instrucción**. Al arrancar, la tarea entra en la cola de siempre: la ves en **En vivo**, te avisa al terminar y sale en el chat con el nombre `⏰ <rutina>`.

- **Por horario**: cada día a una hora (eliges los días) o cada cierto número de horas. La hora es la de tu zona (por defecto `America/Havana`, se cambia arriba en la pestaña). Si Studio estaba apagado a esa hora, aún arranca si vuelve dentro de la hora siguiente.
- **Cuando falla el CI de GitHub**: al crearla te da una dirección (`https://tu-studio/gancho/<id>`) y una clave. En GitHub: *Settings → Webhooks → Add webhook*, pega la dirección, `application/json`, la clave como *Secret* y marca solo **Workflow runs**. Solo arranca si el flujo falla o se pasa de tiempo, una vez por commit. Al agente le llegan el repositorio, la rama, el commit, el flujo y el enlace (nada de textos libres del commit).
- **Cuando termine otra rutina** (cadena): eliges cuál y si arranca cuando salió bien, cuando falló o siempre. Recibe la respuesta final de la anterior, así una revisa y la siguiente arregla. Como mucho 5 seguidas, y no deja montar círculos.
- **Webhook**: cualquier servicio llama con `POST` a la dirección y la cabecera `Authorization: Bearer <clave>` (o la firma de GitHub). El cuerpo le llega al agente como datos, nunca como órdenes.
- **▶ Ejecutar ahora** la lanza a mano para probarla.

Límites para que no se desboquen:
- máximo de veces al día por rutina (6 por defecto) y **40 en total**;
- no se repite si la anterior sigue en cola o en marcha;
- **⏸ Pausar todas** las para de golpe;
- **"Pregúntame antes" va siempre activo** en las rutinas, aunque lo tengas apagado en el chat.

La clave se enseña una sola vez; si la pierdes, pide una nueva. GitHub tiene que poder llegar a tu Studio por HTTPS: si solo entras por túnel SSH, usa rutinas por horario. Se guardan en `data/rutinas.json`.

## 📱 Tareas desde Telegram

Con el bot de avisos ya configurado, en **Chats → Avisos por Telegram** marca **Mandar tareas desde Telegram**. Después, en tu chat privado con el bot:
- `/tarea <lo que quieres>`: entra en la cola de Studio, como si lo escribieras en el chat. Te avisa al terminar.
- `/estado`: qué se está haciendo, qué hay en cola y si algo te espera.
- Tus comandos rápidos también valen: `/revisar el login`.

Seguridad: solo se aceptan mensajes de tu chat privado, escritos después de activarlo y de los últimos 5 minutos (lo que quedó guardado en Telegram no arranca nada). Esas tareas van siempre con **"pregúntame antes"**, como las rutinas. Quien tenga tu Telegram podría mandar tareas: actívalo solo si tu cuenta tiene verificación en dos pasos.

## 🔍 Buscar en los chats

En **Chats**, la caja de búsqueda mira el título y los mensajes de todos tus chats (sin importar tildes ni mayúsculas). Al pulsar un resultado se abre el chat en ese mensaje.

## Ver los cambios y deshacer un archivo

Debajo de cada tarea que cambió archivos sale la lista: cada archivo con sus líneas añadidas y quitadas (`+12 −3`).
- **Ver** enseña lo que cambió en ese archivo, en verde lo nuevo y en rojo lo quitado.
- **↶** deshace solo ese archivo: vuelve a como estaba antes de la tarea (o se borra si la tarea lo creó). Queda guardado como una foto más.
- No lo deshace si después volvió a cambiar (otra tarea, la terminal o a mano), para no perder nada. Tampoco dentro de proyectos con su propio git.
- Si deshaces un archivo, el botón de deshacer la tarea entera ya no sirve para esa tarea: sigue con los archivos uno a uno.

## ⚡ Comandos rápidos

En **Chats → Comandos rápidos** guardas instrucciones que usas a menudo. En el chat escribes `/` y te sugiere los que tienes (flechas y Tab o Enter para elegir).
- `{texto}` se cambia por lo que escribas detrás: `/revisar el login` → "Revisa los últimos cambios… el login". Si la instrucción no tiene `{texto}`, lo que escribas va al final.
- Cada comando puede llevar su agente (p. ej. `/revisar` con el Revisor); si no, usa el que tengas elegido.
- Trae tres de ejemplo (`/revisar`, `/explicar`, `/pruebas`) que puedes cambiar o borrar. Se guardan en `data/plantillas.json`.

## 🧠 Memoria del proyecto

En **Chats → Memoria del proyecto** escribes lo que cualquier agente debe saber siempre: tecnologías, convenciones, qué no tocar, decisiones ya tomadas. Se añade a las instrucciones del agente principal y de cada subagente al empezar un chat nuevo (máx. 8000 caracteres). Se guarda en `data/memoria.md`, fuera del directorio de trabajo.

## Cómo funcionan los subagentes

1. El **agente principal** (por defecto *Orquestador*) recibe tu mensaje y la lista de subagentes activos.
2. Si necesita ayuda escribe `@delegar <id>: <tarea>` (por ejemplo `@delegar revisor: revisa server/auth.js`).
3. Studio ejecuta cada subagente con sus propias instrucciones, en la misma carpeta, y le devuelve los resultados al principal.
4. El principal integra todo y te responde. Ves en vivo cada delegación, cada comando y cada archivo modificado.
5. Cualquiera de ellos puede escribir `@preguntar: <pregunta>` cuando necesita que decidas algo.

Agentes incluidos: **Orquestador** (principal), **Programador**, **Revisor**, **DevOps** y **Documentador**.

## Skills

Las skills usan el formato abierto **Agent Skills** (`SKILL.md`, ver [agentskills.io](https://agentskills.io)), el mismo que entienden Codex, Claude Code y otras herramientas. Las activas se enlazan en `data/home/.agents/skills`, que es donde Codex las busca.

Incluidas (MIT): `commit-convencional`, `servidor-seguro`, `revision-seguridad`, `plan-de-tarea` y `estilo-cubaxnova` (ejemplo de guía de estilo para generar arte de un juego).

Desde el panel **Skills → Importar** puedes traer más de:
- [`anthropics/skills`](https://github.com/anthropics/skills)
- [`openai/skills`](https://github.com/openai/skills) (carpeta `skills/.curated`)
- cualquier repo público `dueño/repo`

Llegan **desactivadas**; revisa la licencia de cada una antes de activarla.

## Instalación en un VPS (aislada, sin tocar tus otros proyectos)

```bash
sudo git clone https://github.com/CubaXnova/cubaxnova-studio.git /opt/cubaxnova-studio
sudo bash /opt/cubaxnova-studio/scripts/instalar-vps.sh
```

El instalador:
- crea un usuario propio `studio` (sin acceso a tus otros proyectos);
- usa su propio puerto (`7860`, solo en `127.0.0.1`) y comprueba que esté libre;
- instala las dependencias y **Codex CLI dentro del proyecto** (no global);
- si tu Node es viejo, descarga uno solo para el proyecto en `/opt/cubaxnova-studio/.node`;
- crea el servicio `cubaxnova-studio` con límites de memoria y CPU;
- **no** toca nginx, bases de datos ni otros servicios, y no hace `apt upgrade`.

Después:

```bash
# 1) Conectar Codex con tu cuenta de ChatGPT (una sola vez; el instalador te muestra el comando exacto)
sudo -u studio -H bash -c "cd /opt/cubaxnova-studio && npm run codex-login"
#    o con clave de API:
#    sudo -u studio -H bash -c "cd /opt/cubaxnova-studio && echo 'sk-...' | npm run codex -- login --with-api-key"

# 2) Desde tu PC o móvil, abrir un túnel SSH y entrar
ssh -L 7860:127.0.0.1:7860 usuario@IP_DEL_VPS
#    y abrir http://localhost:7860  (la contraseña está en /opt/cubaxnova-studio/.env)
```

¿Prefieres un dominio con HTTPS? Mira `deploy/nginx-ejemplo.conf` (es un archivo nuevo, no modifica los de tus otros sitios).

Actualizar: `sudo bash /opt/cubaxnova-studio/scripts/actualizar.sh` (baja lo último, instala dependencias y reinicia).

Desinstalar: `sudo bash /opt/cubaxnova-studio/scripts/desinstalar-vps.sh`

## Desarrollo local

```bash
npm install
cp .env.example .env   # pon una contraseña
npm run codex-login
npm run dev            # http://127.0.0.1:7860
```

## Configuración (`.env`)

| Variable | Por defecto | Para qué |
|---|---|---|
| `STUDIO_PASSWORD` | — | Contraseña de la web (obligatoria) |
| `STUDIO_HOST` / `STUDIO_PORT` | `127.0.0.1` / `7860` | Dónde escucha |
| `STUDIO_WORKSPACE` | `./workspace` | Carpeta donde trabajan los agentes |
| `CODEX_MODEL` | (el de Codex) | Modelo a usar |
| `CODEX_SANDBOX` | `workspace-write` | `read-only`, `workspace-write` o `danger-full-access` |
| `STUDIO_MAX_DELEGATIONS` | `3` | Subagentes como máximo por turno |

En el VPS se usa `CODEX_SANDBOX=danger-full-access` porque la caja propia de Codex (`bwrap`) no funciona en Ubuntu reciente sin tocar AppArmor. La protección la pone systemd: el servicio corre como `studio`, solo puede escribir en `/opt/cubaxnova-studio`, el resto del sistema es de solo lectura y `/home` y `/root` están ocultos.

## Seguridad

- Escucha solo en `127.0.0.1`. No lo expongas a internet sin HTTPS.
- La IA y la terminal solo pueden escribir en `workspace/` y `data/`: no pueden modificar el código de Studio ni tus proyectos.
- ↶ Deshacer no cubre lo que cambie dentro de un proyecto clonado con su propio `.git` en el workspace; Studio avisa cuando pasa.
- Login con contraseña, cookie `HttpOnly` + `SameSite=Strict`, límite de intentos y comprobación de origen en WebSockets.
- La terminal y Codex corren como el usuario `studio`: lo que hagan no alcanza a otros usuarios ni proyectos.
- El login de Codex, los chats y tus agentes/skills viven en `data/` (fuera de git).
- **Ojo: el aislamiento impide escribir, no leer.** Por permisos normales de Linux, el usuario `studio` puede leer carpetas como `/opt` o `/var/www`. Para que la IA no lea tus otros proyectos (y sus `.env`), ocúltalos con `deploy/aislamiento-ejemplo.conf` (explicado dentro del archivo).
- La IA no recibe la contraseña de la web en sus variables de entorno.
- `/gancho/<id>` (rutinas por webhook) es la única ruta pública sin sesión: exige la firma o la clave de esa rutina, bloquea una IP tras 20 intentos fallidos en 10 minutos y solo mete la tarea en la cola, con sus límites y con "pregúntame antes" activo.
- La página tiene Content-Security-Policy: las imágenes de otras webs que escriba la IA no se cargan solas (salen como enlace), para que no puedan usarse para sacar datos.

## Estructura

```
server/      Node.js: rutas, Codex + subagentes, librería, terminal, login
public/      Interfaz (HTML/CSS/JS sin compilación)
library/     Agentes y skills que trae el proyecto
data/        Tus chats, login de Codex, agentes/skills propios e importados (no se sube a git)
scripts/     Instalar/desinstalar en VPS, utilidades de Codex
deploy/      Servicio systemd y ejemplo de nginx
```

## Licencia

MIT. Contribuciones bienvenidas.
