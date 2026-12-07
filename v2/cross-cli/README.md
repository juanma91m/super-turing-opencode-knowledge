# Knowledge de sólo lectura para Codex, Claude Code y agy

El addon publica un solo punto de entrada; las tres configuraciones sólo
registran sus modos. No hay segundo backend ni sincronización de datos.

- `engram`: lanza el binario publicado con `mcp --tools` y las seis lecturas del
  contrato vigente: búsqueda, contexto, observación, sugerencia de topic,
  proyecto actual y diagnóstico. No reexpone `mem_review`, que también escribe.
  La lista positiva se comparte con OpenCode en `../engram-tools.json`;
  una herramienta nueva del backend no se habilita automáticamente.
- `qdrant`: expone sólo `knowledge_search` y delega en `knowledge_search.sh`
  del release activo. Acepta consulta, scope/proyecto/fuente opcionales y un
  máximo de 10 hits. El modelo no puede seleccionar directorio de storage,
  colección, ejecutable, servicio de embeddings ni subcomandos. Se conserva el
  wrapper del dueño, sus locks y su configuración de máquina.

Ambos modos reciben argumentos fijos del operador al registrar el MCP:

```text
/ruta/node /ruta/knowledge/v2/cross-cli/reader.mjs <engram|qdrant> /home/instalación /ruta/core /workspace/físico
```

`npm ci --ignore-scripts` prepara las dependencias del transporte. Cada inicio
valida el release con `opencode-stack/v2/install/active-release.mjs`. Se conservan
los defaults de scope del backend: **no son una ACL de proyecto**. Sólo habilitar
para un operador y modelo autorizados a leer ese contenido. En un cliente diario,
no registrar este perfil junto a las entradas legacy de Knowledge ni usarlo para
justificar acceso al CLI o DB nativa. La restricción cubre este MCP, no un shell
independiente o una extensión del cliente.

**Sólo lectura de herramientas**, no modo físico de los stores. Engram puede
usar WAL y hacer sus tareas normales de apertura sobre una DB existente;
Qdrant puede abrir locks/caché y usar el embedder configurado. El adaptador no
inyecta autosync, no instala persistencia y no tiene operaciones de indexación.

## Uso desde las instalaciones habituales

Abrí `codex`, `claude` o `agy` como siempre. Los registros nativos `engram` y
`knowledge_corpus` usan este mismo lector. Se mantiene el nombre `engram` para
que las referencias existentes a `mcp__engram__mem_search` no cambien. El
registro anterior de Engram en Codex y Claude se sustituye, no se carga en
paralelo. OpenCode conserva su catálogo y sus permisos. No se necesita otro
launcher, perfil ni login; las sesiones que ya estaban abiertas pueden
requerir reabrirse.

La guarda cubre estas herramientas: no deshabilita shell, otros MCP ni
helpers ajenos. Antes de usar contenido de trabajo, verificá que el proveedor
seleccionado esté autorizado para recibirlo. Para revertir, retirar
`knowledge_corpus` y restaurar el registro `engram` anterior donde existía
(o quitar ambos en `agy`). No se toca ningún store.

## Validación del paso 1

Requiere Core local, Node, Bubblewrap, tres clientes ya instalados y sus
runtimes actuales. Las siguientes variables señalan binarios existentes, no
stores. La prueba copia el **binario** Engram a un temporal para aislar el
fixture; genera ambos stores desde cero con datos falsos y los elimina.

```bash
TMPDIR=/ruta/temporal/aprobada \
KNOWLEDGE_TEST_CORE=/ruta/opencode-stack \
KNOWLEDGE_TEST_ENGRAM=/ruta/engram \
KNOWLEDGE_TEST_QDRANT_PYTHON=/ruta/venv/bin/python \
node --test test/reader.test.mjs
```

La prueba valida ambos backends locales con embeddings sintéticos, consulta por
MCP y rechazo de mutaciones. La sonda nativa, sin red ni inferencia, comprueba
el catálogo exacto que reciben Codex, Claude Code y agy. No equivale a ejecutar
una conversación de usuario ni a haber registrado los MCP en perfiles diarios.

En el perfil actual se retiró la escritura de grupo del binario Engram
(`0775` → `0755`) sin alterar sus bytes. Ambos backends pasaron una consulta
local sin inferencia, con los resultados suprimidos y sin solicitar escrituras.
También se verificó el catálogo real en los tres clientes, en perfiles
temporales sin red: seis herramientas de Engram y una de Qdrant. Queda fuera
de esa prueba un turno autenticado con el proveedor de cada CLI; no se usaron
cuentas ni se envió contenido de trabajo.
