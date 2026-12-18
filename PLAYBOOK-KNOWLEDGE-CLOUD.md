# Playbook: Engram Cloud local-first

## Boundary

- Cada PC usa su propio `~/.engram/engram.db` como source of truth local.
- Engram Cloud replica por proyecto; no está en el request path del MCP.
- Todo cliente con token requiere HTTPS verificado, incluso en la misma PC.
  HTTP sólo entre proxy y backend dentro del despliegue privado.
- Postgres es estado del servidor. Nunca montar `~/.engram` en Docker.
- No usar NFS, Syncthing o Dropbox para compartir SQLite.
- Qdrant no forma parte de esta fase.

## Servidor

Ver [HTTPS y migración sobre copia](./server/HTTPS.md) antes de activar 3.7.2.
El deployment usa un Compose con
`engram-cloud` y `postgres` separados, sin publicar Postgres. `.env` contiene
secretos y no se versiona.

## Configuración de cada cliente

```bash
umask 077
cp -n knowledge/knowledge-sync.conf.example ~/.config/opencode/knowledge-sync.conf
```

Configurar:

- URL HTTPS del servidor y confianza en la CA limitada al proceso de sync;
- token de sync, nunca el token admin;
- allowlist comma-separated de proyectos existentes;
- timeout.

El archivo se parsea como datos y no ejecuta shell. Los proyectos se ordenan y
deduplican antes de sincronizar. Deben existir en `engram projects list` o estar
explícitamente enrolados —esto permite el primer pull de un cliente vacío— y
coincidir con la allowlist del servidor.

## Bootstrap explícito por proyecto

Ejecutar proyecto por proyecto. Nunca usar `--all` ni scripts masivos:

```bash
export ENGRAM_CLOUD_SERVER=https://engram-cloud.example.internal:8443
export SSL_CERT_FILE=/ruta/local/ca.crt
# Inyectar sólo el token de sync por el mecanismo privado del cliente.

engram cloud status
engram cloud enroll super-turing-opencode-knowledge
engram cloud upgrade doctor --project super-turing-opencode-knowledge --json
engram cloud upgrade repair --project super-turing-opencode-knowledge --dry-run
```

No trasladar garantías del parche histórico de diagnóstico al cliente 3.7.2.
Investigar primero sobre una copia consistente. Un `400` por contenido
comprimido en el servidor anterior no se arregla reparando SQLite.

Backlog legacy de un proyecto unenrolled es informativo y no bloquea operaciones
Cloud actuales. El proyecto seguirá apareciendo como no listo para bootstrap por
falta de enrollment, pero ese backlog no es motivo para enrolarlo ni repararlo.
En proyectos enrolled, los mismos defectos sí bloquean replicación.

Si el doctor de un proyecto enrolled reporta metadata legacy, revisar la
secuencia/hash y el backup local antes de ejecutar cualquier `--apply`. El addon
no automatiza reparaciones. Solo con aprobación explícita:

```bash
engram cloud upgrade repair --project super-turing-opencode-knowledge --apply
engram cloud upgrade bootstrap --project super-turing-opencode-knowledge --resume
```

Después de la autorización del operador, probar **un solo proyecto** con
una configuración privada separada (`0600`). Los wrappers sin `--config`
operan sobre toda la lista configurada. Revisar las fases, no sólo el exit
code del status: `/health` no comprueba autenticación ni replicación.

```bash
~/.config/opencode/scripts/knowledge-sync-status --config /ruta/al/piloto.conf
# Sólo con autorización de pull y push:
~/.config/opencode/scripts/knowledge-sync --config /ruta/al/piloto.conf
~/.config/opencode/scripts/knowledge-sync-status --config /ruta/al/piloto.conf
```

## Semántica de los wrappers

- `knowledge-push`: sube cambios locales proyecto por proyecto.
- `knowledge-pull`: importa cambios remotos proyecto por proyecto.
- `knowledge-sync`: para cada proyecto hace pull y luego push.
- Si el pull de un proyecto falla, no hace push de ese proyecto en ese ciclo,
  pero continúa con los demás.
- Un lock machine-local evita solapamiento manual/timer.
- Los fallos quedan en el estado local y retornan non-zero; no borran mutations
  ni alteran `last_acked_seq` directamente.
- `ENGRAM_CLOUD_AUTOSYNC` se fuerza a `0` para no competir con el timer.

Estado operativo:

```bash
~/.config/opencode/scripts/knowledge-sync-status
journalctl --user -u opencode-knowledge-sync.service
```

## Timer horario

Instalar unidades en cualquier momento, pero habilitar el timer solo después de
que todos los proyectos configurados estén enrolados, reparados cuando aplique y
tengan un sync manual exitoso.

```bash
~/.config/opencode/scripts/knowledge-sync-timer install
~/.config/opencode/scripts/knowledge-sync-timer enable
~/.config/opencode/scripts/knowledge-sync-timer status
```

Usa `OnCalendar=hourly`, `Persistent=true` y jitter de hasta cinco minutos. El
timer puede fallar mientras el servidor está apagado; el MCP y SQLite local
siguen funcionando y el próximo ciclo vuelve a intentar.

Para remover solo la automatización:

```bash
~/.config/opencode/scripts/knowledge-sync-timer uninstall
```

No elimina config, secretos, SQLite ni estado de diagnóstico.
