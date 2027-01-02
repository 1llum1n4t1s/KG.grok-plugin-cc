[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português (Brasil)](README.pt-BR.md)

# Plugin de Grok para Claude Code y Codex

Ejecute Grok Build desde Claude Code o Codex para revisiones de código, auditorías de repositorios, búsquedas en X, tareas delegadas y generación de imágenes. Este proyecto es un fork de [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc); consulte [NOTICE](NOTICE).

## Requisitos e instalación

Instale [Grok Build](https://x.ai/cli) (debe admitir `grok agent stdio`; ejecute `grok update` si es necesario), inicie sesión o configure su clave de API, e instale Git 2.45 o posterior (o una compilación de Git con `--no-lazy-fetch` retroportado). En Windows, macOS y Linux, instale Bun 1.5.0 o posterior; no se utiliza Node.js. El uso de Grok se factura a la cuenta o a la clave de API utilizada. Los helpers de Windows vienen incluidos; no se necesita Rust ni MSVC. En Windows, `git.exe` debe estar en PATH; no se admiten entornos que solo ofrezcan `git.cmd`.

En Claude Code:

```text
/plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
/plugin install grok@kagayoi-grok
```

Para Codex:

```bash
codex plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
codex plugin add grok@kagayoi-grok
```

Inicie una nueva tarea de Codex para cargar sus skills. Instale por separado en cada host.

### Actualizaciones

Active la actualización automática en `/plugin` > **Marketplaces** > `kagayoi-grok` (desactivada por defecto), o ejecute `claude plugin update grok@kagayoi-grok` y luego `/reload-plugins`. Para Codex, ejecute `codex plugin marketplace upgrade kagayoi-grok` e inicie una nueva tarea.

## Comandos

Claude Code expone `/grok:review`, `/grok:adversarial-review`, `/grok:audit`, `/grok:imagine`, `/grok:video`, `/grok:rescue`, `/grok:status`, `/grok:result`, `/grok:cancel`, `/grok:transfer`, `/grok:x` y `/grok:setup`. En Codex, seleccione la skill `grok:source-command-<name>` correspondiente. La revisión, la auditoría y la búsqueda en X son de solo lectura; rescue puede solicitar ediciones. Ejecute `/grok:setup` cuando fallen la instalación o la autenticación. `/grok:setup` también muestra los modelos disponibles, el modelo predeterminado y el uso restante del plan cuando Grok puede informarlo.

- `/grok:review --scope working-tree` revisa los cambios sin confirmar. En Windows, `auto` y `working-tree` necesitan una instantánea segura completa y fallan sin ella. En macOS/Linux, los archivos que no se pueden leer de forma segura, como los archivos de Git LFS modificados, se omiten y se indican en el resultado. Use `--scope branch` o `--base <ref>` para los cambios confirmados. En Windows, un repositorio con archivos asignados a Git LFS (con o sin seguimiento) no puede usar `working-tree`, ni `auto` con cambios sin confirmar; use allí `--scope branch` o `--base <ref>`.
- `/grok:audit authentication` centra una auditoría de todo el repositorio. `/grok:rescue <task>` delega una tarea. La revisión, la revisión adversarial y la auditoría aceptan `--language <BCP 47 tag>` y `--effort <low|medium|high>`.
- `/grok:imagine <description>` copia la imagen generada en `grok-imagine/` dentro del espacio de trabajo, o en `--output <path>` dentro de él. Con `grok login` usa el fondo de uso semanal compartido de la suscripción. Cuando `XAI_API_KEY` está definida, se detiene hasta que se pase `--allow-api-billing`: las imágenes por API se facturan a las tarifas de xAI (desde 0,04 USD/imagen para `grok-imagine-image-2.0`).
- `/grok:video --first-frame <path> <description>` genera un vídeo corto (8 segundos y 720p por defecto) y copia el MP4 en `grok-video/` del espacio de trabajo, o en `--output <name>` dentro de él. Se configura con `--duration <1-15>`, `--resolution <480p|720p>`, `--aspect <1:1|16:9|9:16|4:3|3:4|3:2|2:3>`, `--first-frame`, `--last-frame`; las imágenes de fotograma son rutas absolutas dentro del espacio de trabajo. La facturación es como en `/grok:imagine`, incluido `--allow-api-billing`. Nunca vuelve a generar por sí solo; si la opción Zero Data Retention lo rechaza, cámbiela con `/privacy` en grok. Se requiere al menos uno de `--first-frame` / `--last-frame`.

El companion aplica una lista de permisos de solo lectura y comprueba las rutas de las solicitudes de archivos de ACP; las tareas de escritura solicitadas explícitamente pueden modificar el espacio de trabajo. No es un sandbox del sistema operativo y no garantiza un aislamiento de acceso completo, incluido a través de enlaces simbólicos. Revise la salida y los cambios de Grok antes de confiar en ellos.

Los repositorios que usan git-crypt o un filtro de Git propio, o que muestran indicios de haberlo usado (en atributos, historial, configuración local de Git, submódulos o repositorios internos), no se revisan, y no hay opción para omitirlo. Los repositorios que solo usan Git LFS sí se pueden revisar. No es posible distinguir un repositorio en el que no queda ningún indicio. La revisión al detenerse permite que Claude se detenga e informa de que no se ejecutó.

### Ejecución en segundo plano, reanudación y traspaso

- Las ejecuciones se realizan en primer plano y devuelven su resultado directamente. Con `--background`, la revisión, la revisión adversarial, la auditoría y rescue devuelven de inmediato un ID de trabajo. `/grok:status [job-id]` muestra el progreso (`--wait` espera a que termine el trabajo), `/grok:result [job-id]` muestra la respuesta y `/grok:cancel [job-id]` detiene el trabajo. Las ejecuciones en primer plano también aparecen en la lista.
- `/grok:rescue --resume [job-id] <task>` continúa una tarea de rescue anterior del mismo repositorio en su sesión de Grok, y `--fresh` inicia una nueva. El permiso para editar no se hereda de la ejecución anterior.
- `/grok:transfer [--source <claude-jsonl>]` (solo en Claude Code) pasa la conversación actual de Claude a una nueva sesión de Grok y muestra el comando `grok --resume <session-id>` para continuarla. Lo que usted y Claude han escrito se envía a xAI; se omiten las entradas y salidas de herramientas, el razonamiento y los mensajes de subagentes. Solo se pueden usar transcripciones dentro de `~/.claude/projects`. Ponga entre comillas simples las rutas que contengan espacios.
- `/grok:setup --enable-review-gate` (solo en Claude Code) hace que Grok revise el último turno cada vez que Claude se detiene en este repositorio. Si Grok encuentra un problema, Claude continúa una vez para corregirlo. Está desactivado de forma predeterminada, y cada revisión consume cuota de Grok. Desactívelo con `--disable-review-gate`.
- Los registros de trabajos se guardan fuera del repositorio, en el directorio de datos del plugin, hasta 50 por repositorio. Contienen la respuesta y los primeros 96 caracteres de la petición. Cuando termina una sesión de Claude Code, se detienen sus trabajos en curso y se eliminan sus registros.

## Servidor MCP

Los clientes MCP que no pueden cargar plugins y las pasarelas como Toolport pueden usar el servidor stdio incluido. Clónelo con `git clone https://github.com/1llum1n4t1s/KG.grok-plugin-cc` y sustituya `<plugin-root>` por la ruta absoluta de `plugins/grok` dentro del clon; actualícelo con `git pull`. No use la caché de plugins del host, cuya ruta cambia con cada versión.

```json
{
  "command": "bun",
  "args": ["--config=<plugin-root>/config/bunfig.toml", "--no-env-file", "<plugin-root>/scripts/grok-mcp.mjs"]
}
```

Ofrece `review`, `adversarial_review`, `audit`, `x_search`, `rescue`, `imagine`, `video` y `setup`. `cwd` debe ser una ruta absoluta. `rescue` solo edita archivos con `write: true`; `imagine` y `video` guardan archivos dentro de `cwd`; las demás son de solo lectura. En Claude Code y Codex basta con el plugin.

Configure el tiempo de espera de las solicitudes del cliente en al menos 600 segundos. El servidor detiene la ejecución a los 590 segundos; cámbielo con `GROK_MCP_TIMEOUT_SECONDS`, siempre al menos 10 segundos por debajo del límite del cliente, para que aún pueda llegar el resultado de una ejecución detenida.

## Idioma de visualización

Los mensajes del companion siguen `GROK_PLUGIN_LANGUAGE`, luego `LC_ALL`, `LC_MESSAGES`, `LANG`, el idioma del sistema y, por último, el inglés (`ja`, `en`, `zh-CN`, `zh-TW`, `ko`, `es`, `fr`, `de`, `pt-BR`). `--language` es independiente: establece el idioma del texto de revisión de Grok.

## Solución de problemas

- HTTP 402 con `usage balance exhausted`: el saldo de uso de Grok Build (compartido con la generación de imágenes de la suscripción) se ha agotado; reintente cuando se recupere.
- Si las herramientas de imagen requieren una suscripción SuperGrok, use un plan que incluya Imagine o una clave de API con `--allow-api-billing`.
- Un tiempo de espera agotado, una denegación de permisos, una revisión incompleta o una detención del agente sin confirmar son una invocación fallida; no trate la salida parcial como completa.
- Imágenes de referencia: `--image <path>` (repetible) pasa un archivo PNG, JPEG o WebP para editarlo o usarlo como referencia. El archivo puede estar fuera del repositorio y no se modifica. Al editar una sola imagen se conserva su relación de aspecto.
- Modelos de imagen: `--image-model <id>` (`GROK_PLUGIN_IMAGE_MODEL`) y, para ediciones, `--image-edit-model <id>` (`GROK_PLUGIN_IMAGE_EDIT_MODEL`). El valor predeterminado es `grok-imagine-image-2.0`, salvo que usted mismo defina `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE`. Pase `auto` para que Grok elija. `--effort` establece la profundidad de razonamiento del chat, no la calidad de la imagen.
- En revisiones y tareas de solo lectura se deniegan Python, Node.js, Bun y los wrappers de shell; use las herramientas de archivos integradas para inspeccionar las evidencias.

Para compilaciones desde el código fuente y validación, consulte [Desarrollo](CONTRIBUTING.md#english). La estructura del runtime se describe en [DESIGN.md](DESIGN.md).
