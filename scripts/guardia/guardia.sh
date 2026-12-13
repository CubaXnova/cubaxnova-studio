#!/usr/bin/env bash
# Guardia del modo "pregúntame antes" de CubaXnova Studio.
# Se instala con el nombre de cada comando vigilado (git, rm, ssh…). Si lo que pide la IA es peligroso,
# pregunta a Studio y espera tu respuesta; si no, ejecuta el comando real al momento.
# Prueba sin preguntar nada:  STUDIO_GUARDIA_DECIDIR=1 scripts/guardia/git push   -> imprime "preguntar" o "directo"
set -u
NOMBRE="$(basename "$0")"
AQUI="$(cd "$(dirname "$0")" && pwd -P)"

# Busca el programa real en el PATH, saltando esta carpeta.
real=""
IFS=: read -r -a dirs <<< "${PATH:-}"
for d in "${dirs[@]}"; do
  [ -n "$d" ] || continue
  dr="$(cd "$d" 2>/dev/null && pwd -P)" || continue
  [ "$dr" = "$AQUI" ] && continue
  if [ -x "$d/$NOMBRE" ] && [ ! -d "$d/$NOMBRE" ]; then real="$d/$NOMBRE"; break; fi
done

peligroso() {
  case "$NOMBRE" in
    rm)
      # Borrar carpetas enteras (rm -r) se pregunta, SALVO dentro del workspace (ahí ↶ Deshacer lo recupera) o en /tmp.
      local rec=0 opts=1 t r ws
      local -a objetivos=()
      for a in "$@"; do
        if [ $opts -eq 1 ]; then
          case "$a" in --) opts=0; continue ;; --recursive) rec=1; continue ;; --*) continue ;; -*[rR]*) rec=1; continue ;; -*) continue ;; esac
        fi
        objetivos+=("$a")
      done
      [ $rec -eq 1 ] || return 1
      ws="$(realpath -m "${STUDIO_GUARDIA_WORKSPACE:-/nada}")"
      for t in "${objetivos[@]}"; do
        r="$(realpath -m -- "$t")"
        # Borrar el workspace entero (o una carpeta que lo contiene) siempre se pregunta.
        [ "$r" = "$ws" ] && return 0
        case "$ws/" in "$r"/*) return 0 ;; esac
        case "$r" in "$ws"/?*|/tmp/?*|/var/tmp/?*) ;; *) return 0 ;; esac
      done
      return 1 ;;
    git)
      # Salta las opciones generales (-C ruta, -c clave=valor, --algo) hasta el subcomando.
      while [ $# -gt 0 ]; do
        case "$1" in -C|-c|--git-dir|--work-tree|--namespace) shift 2 ;; -*) shift ;; *) break ;; esac
      done
      sub="${1:-}"; [ $# -gt 0 ] && shift
      case "$sub" in
        push) return 0 ;;
        clean) for a in "$@"; do case "$a" in -n|--dry-run) return 1 ;; esac; done; return 0 ;;
        reset) for a in "$@"; do [ "$a" = "--hard" ] && return 0; done; return 1 ;;
        branch) for a in "$@"; do case "$a" in -D|--delete) return 0 ;; -d) return 0 ;; esac; done; return 1 ;;
        checkout|restore) for a in "$@"; do case "$a" in .|--|-f|--force) return 0 ;; esac; done; return 1 ;;
        *) return 1 ;;
      esac ;;
    # Salir a otras máquinas, tocar bases de datos o tareas programadas: siempre se pregunta.
    ssh|scp|rsync|sftp|mysql|mariadb|psql|redis-cli|mongosh|crontab|systemctl) return 0 ;;
    *) return 1 ;;
  esac
}

if ! peligroso "$@"; then
  [ "${STUDIO_GUARDIA_DECIDIR:-}" = "1" ] && { echo directo; exit 0; }
  [ -n "$real" ] || { echo "guardia: no encuentro '$NOMBRE'" >&2; exit 127; }
  exec "$real" "$@"
fi
[ "${STUDIO_GUARDIA_DECIDIR:-}" = "1" ] && { echo preguntar; exit 0; }
[ -n "$real" ] || { echo "guardia: no encuentro '$NOMBRE'" >&2; exit 127; }

# Pregunta a Studio (con Node, que siempre está). Sin respuesta = NO.
if node "$AQUI/preguntar.mjs" "$NOMBRE" "$@"; then
  exec "$real" "$@"
fi
echo "Studio: el usuario NO autorizó este comando: $NOMBRE $*" >&2
echo "No lo intentes de otra forma: explica en tu respuesta qué querías hacer y por qué." >&2
exit 126
