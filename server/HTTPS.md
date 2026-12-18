# Engram Cloud 3.7.2 en una LAN privada

Separar tres operaciones: servir HTTPS, migrar el servidor y autorizar la
réplica. TLS por sí solo no corrige el `400` del servidor antiguo: el cliente
3.7.2 usa un sobre comprimido en `/sync/push`. No degradar el cliente ni
alterar el contenido o su `Content-Type` en el proxy.

## Preparación

Desde la raíz del addon en Linux, usar Docker Compose con `!reset`, OpenSSL 3
y el [builder del addon](../PLAYBOOK-KNOWLEDGE-ENGRAM.md#base-del-build-gestionado-engram-372).
No usar un checkout como contexto Docker. La imagen sólo necesita el binario
estático del commit y parche fijados. No publicar la imagen.

```bash
set -eu
umask 077
stage=$(mktemp -d)
CGO_ENABLED=0 bash scripts/build-engram-candidate.sh "$stage/engram"
docker build --network=none -f - -t opencode-knowledge-engram:3.7.2-opencode.1 \
  "$stage" < server/Dockerfile.cloud-v3
rm -- "$stage/engram"
rmdir -- "$stage"
```

Descargar el digest de HAProxy de `compose.tls.yaml` y disponer de la misma
imagen PostgreSQL 16 que en el origen. Ensayo opt-in con proyecto Compose
aleatorio, PostgreSQL temporal, dos clientes sintéticos y `127.0.0.1:8443`
libre. No carga la configuración de producción:

```bash
KNOWLEDGE_TLS_SMOKE_BIN=/ruta/al/engram-3.7.2 \
  python3 -B -m unittest discover -s tests -p test_cloud_tls.py -v
```

Reservar una IPv4 de LAN. Elegir un directorio **nuevo**, fuera del repo,
bajo un directorio privado `0700` del usuario. Ejemplo:

```bash
export ENGRAM_TLS_ADDRESS=192.168.10.50
export ENGRAM_TLS_DIR="$HOME/.local/state/engram-private/tls"
export ENGRAM_TLS_UID="$(id -u)" ENGRAM_TLS_GID="$(id -g)"
mkdir -p -m 700 "$(dirname "$ENGRAM_TLS_DIR")"
bash server/prepare-tls.sh "$ENGRAM_TLS_DIR" "$ENGRAM_TLS_ADDRESS" 192.168.10.0/24
```

El proxy sólo monta su configuración y `proxy/` de sólo lectura. Guardar
`ca.key` fuera de línea; nunca distribuirla ni compartir `server.pem`.
Distribuir sólo `ca.crt` por un canal confiable y validar su huella. Renovar
el certificado de servidor antes de 365 días. La emisión en un directorio
nuevo rota también la CA: coordinar la nueva confianza en todos los clientes.

## Migración por copia

1. Con autorización, pausar los timers y escritores de **todos** los equipos.
   Respaldar cada SQLite por la API online. Conservar los secretos existentes
   mediante el aprovisionamiento local de Compose. No regenerarlos, imprimir la
   configuración resuelta ni mover archivos de configuración a otro equipo.
2. Detener sólo el backend anterior y guardar un `pg_dump --format=custom`
   restringido. Validar con `pg_restore --list` y `pg_restore --file=/dev/null`.
   Conservar el volumen anterior. No compartir la red ni el volumen con v3.
3. Elegir un `ENGRAM_V3_VOLUME` **nuevo**, comprobar que no existe antes
   de crearlo. No reutilizar el del origen. Para todos los comandos v3:

   ```bash
   export ENGRAM_V3_VOLUME=nombre-nuevo-exclusivo
   dc=(docker compose -p opencode-knowledge-v3 -f server/compose.yaml \
       -f server/compose.tls.yaml -f server/compose.cloud-v3.yaml)
   docker volume create "$ENGRAM_V3_VOLUME"
   "${dc[@]}" up -d --pull never --no-build --wait postgres
   ```

4. Verificar el montaje y que el destino está vacío. Restaurar sobre esa
   copia sin `--clean` ni `DROP`, con las mismas identidades del origen:

   ```bash
   "${dc[@]}" exec -T postgres sh -ec \
     'exec pg_restore --single-transaction --exit-on-error --no-password -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
     < "$DUMP_VERIFICADO"
   ```

5. Comparar los datos restaurados antes de iniciar `engram-cloud`. Luego
   levantarlo con `up -d --no-build --pull never --wait engram-cloud`.
   Verificar que las filas originales se conservan; puede materializar bloques
   adicionales al arrancar. Verificar estabilidad tras reiniciar. Sólo entonces
   levantar `engram-tls` con las mismas opciones. No publicar 18080 ni 5432.
6. El arranque local debe esperar Docker e IP, seleccionar explícitamente el
   proyecto, los tres archivos y el volumen externo, y verificar `/health`
   con `curl --cacert "$ENGRAM_TLS_DIR/ca.crt"` sin redirecciones. Evitar que el
   despliegue anterior vuelva a publicar HTTP al reiniciar. No habilitar el timer.

## Piloto y retorno

`https://<IP>:8443/health` debe responder 200 desde la LAN. En la configuración
inicial `/sync/pull`, `/admin/users` y `/dashboard` devuelven 403. No reenviar
el puerto en el router. Tras autorización, admitir sólo la IP del piloto en
`proxy/clients.acl` y recrear únicamente `engram-tls`. La IP no sustituye el
token ni la allowlist de proyectos. Usar `SSL_CERT_FILE` sólo en el proceso de
sync y una configuración `0600` para un proyecto. Seguir el
[playbook](../PLAYBOOK-KNOWLEDGE-CLOUD.md); no lanzar un ciclo general por
haber validado salud. No habilitar la tarea horaria antes de verificar el lote.

Antes de la primera escritura, se puede detener el proyecto v3 sin eliminar
volúmenes y recuperar el servidor anterior con su imagen y volumen originales.
Mantener la réplica suspendida y el backend anterior sin HTTP expuesto en LAN.
Tras cualquier escritura en v3, detener y reconciliar ambos estados antes
de volver: arrancar la copia antigua sin más puede perder cambios.
