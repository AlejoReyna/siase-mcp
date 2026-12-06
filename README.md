# siase-mcp

Servidor local basado en MCP (Model Context Protocol, el estándar que usan los asistentes de IA para llamar herramientas) que permite a tu asistente leer datos de SIASE a través de la extensión **Oh My SIASE**.
Está hecho para estudiantes de la UANL que quieren consultar su horario, avisos, kardex o calificaciones desde Claude Desktop, Gemini CLI, Codex o Cursor sin copiar y pegar pantallas.
**Tus datos nunca salen de tu computadora.**

```text
[Cliente IA] --stdio MCP--> [siase-mcp serve] --socket local--> [siase-mcp host] --native messaging--> [Oh My SIASE] --> SIASE
```

La extensión es la única que lee SIASE dentro de tu navegador. `siase-mcp` solo transporta respuestas de solo lectura por un socket local protegido con un token aleatorio de 32 bytes.

---

## Instalación en 2 minutos

Requisitos: Node.js 20 o superior y Chrome, Brave o Microsoft Edge.

1. **Instala la extensión Oh My SIASE** en tu navegador ([instrucciones en siaseButWithMods](https://github.com/AlejoReyna/siaseButWithMods)) y entra a SIASE al menos una vez para sincronizar tu horario, avisos, kardex o calificaciones.
2. **Activa el puente en ajustes:** dentro de SIASE, ve a **Perfil → Detalles → Ajustes** y enciende **«Permitir que mi IA lea mis datos (MCP)»**.
3. **Registra el host nativo** copiando el ID de la extensión desde `brave://extensions` (o `chrome://extensions`, con *Modo de desarrollador* activado):

```bash
npx siase-mcp install --extension-id TU_EXTENSION_ID
```

4. **Pega la configuración en tu cliente de IA:**

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "siase": {
      "command": "npx",
      "args": ["-y", "siase-mcp", "serve"]
    }
  }
}
```

### Gemini CLI (`~/.gemini/settings.json`)

```json
{
  "mcpServers": {
    "siase": {
      "command": "npx",
      "args": ["-y", "siase-mcp", "serve"]
    }
  }
}
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.siase]
command = "npx"
args = ["-y", "siase-mcp", "serve"]
```

### Cursor (`.cursor/mcp.json` o `~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "siase": {
      "command": "npx",
      "args": ["-y", "siase-mcp", "serve"]
    }
  }
}
```

---

## Qué puede ver tu IA

Todas las herramientas son de **solo lectura**. Las marcadas como **OFF** vienen apagadas y ni siquiera aparecen para tu IA hasta que las actives manualmente con `npx siase-mcp enable <herramienta>`.

| Herramienta | Entrada | Qué devuelve | Por defecto |
| --- | --- | --- | --- |
| `get_next_class` | `{}` | Siguiente clase del día (materia, hora inicio/fin, aula, grupo, minutos que faltan) o `null` | **ON** |
| `get_schedule` | `{ day?: "lun".."sab" }` | Clases del día indicado o de toda la semana | **ON** |
| `get_notices` | `{ limit?: 1..20 }` (default `5`) | Avisos oficiales: título, fecha e indicador de importante | **ON** |
| `get_nexus_courses` | `{}` | Cursos activos en Nexus (UANL): id, nombre, modalidad y fechas | **ON** |
| `get_nexus_activities` | `{ courseId?: number, status?: "pending"\|"submitted"\|"all", upcomingDays?: 1..90 }` | Actividades, evidencias, PIAs y exámenes en Nexus con fecha límite y estatus de entrega (sin calificaciones) | **ON** |
| `get_nexus_activity_detail` | `{ activityId: number, courseId?: number }` | Instrucciones oficiales en texto, etapa, ponderación y fecha límite de una actividad de Nexus | **ON** |
| `get_kardex_summary` | `{}` | Créditos aprobados/totales, promedio, semestre actual y conteos de aprobadas/reprobadas/pendientes | **OFF** |
| `get_grades` | `{ semester?: number }` | Materias con calificación y oportunidad en SIASE | **OFF** |
| `get_nexus_grades` | `{ courseId?: number }` | Calificaciones y ponderación de evidencias, PIAs y exámenes evaluados en Nexus | **OFF** |
| `what_if_average` | `{ grades: [{ subject, grade }] }` | Promedio proyectado (cálculo local) | **OFF** |

Para activar o desactivar herramientas en cualquier momento:

```bash
npx siase-mcp enable get_kardex_summary
npx siase-mcp disable get_kardex_summary
npx siase-mcp status
```

---

## Qué NO hace

- **No escribe en SIASE:** no existe ninguna herramienta para inscribir materias, pagar recibos, enviar mensajes ni navegar por el portal.
- **No guarda contraseñas ni cookies:** `siase-mcp` nunca hace login ni peticiones HTTP a SIASE.
- **No se conecta a internet:** toda la comunicación ocurre en tu propia máquina (stdio, socket local y Chrome Native Messaging).
- **No tiene telemetría:** no envía analíticas, errores ni métricas a ningún servidor externo.

---

## Verifícalo tú mismo

Puedes revisar qué ha consultado tu IA en cualquier momento:

```bash
npx siase-mcp log
```

El log guarda únicamente fecha, nombre de la herramienta, nombres de los parámetros, resultado (`✓`/`✗`) y duración en milisegundos. Nunca guarda tus calificaciones, materias ni valores de respuesta.

Todo lo que crea `siase-mcp` vive en rutas transparentes:

- `~/.siase-mcp/config.json`: lista de herramientas activas.
- `~/.siase-mcp/token`: token aleatorio de 32 bytes (permisos `0600`) que protege el socket local.
- `~/.siase-mcp/bridge.sock` (macOS/Linux) o `\\.\pipe\siase-mcp` (Windows): socket local entre `serve` y `host`.
- `~/.siase-mcp/audit.log`: registro local de llamadas (rotado automáticamente a 1 MB).
- `~/.siase-mcp/siase-mcp-host.sh` (o `.bat` en Windows): script lanzador que usa el navegador.
- Manifiesto de Native Messaging (`com.siase.mcp.json` en `NativeMessagingHosts/` de tu navegador en macOS/Linux, o en `HKCU\Software\...\NativeMessagingHosts\com.siase.mcp` en Windows).

El código completo en `src/` son 5 archivos pequeños (~1,000 líneas en total) con solo dos dependencias (`@modelcontextprotocol/sdk` y `zod`): puedes auditarlo por completo en 15 minutos.

---

## Ejemplos de preguntas para tu IA

- *«¿Cuál es mi siguiente clase hoy y en qué salón es?»*
- *«Muéstrame mi horario del miércoles y dime qué huecos libres tengo.»*
- *«¿Hay algún aviso importante reciente en SIASE?»*
- *«¿Qué evidencias o PIAs me faltan por entregar en Nexus esta semana?»*
- *(Con `get_kardex_summary` activo)* *«¿Cuántos créditos me faltan y cuál es mi promedio actual?»*
- *(Con `what_if_average` activo)* *«Si saco 95 en Redes y 90 en Sistemas Operativos, ¿en cuánto quedaría mi promedio?»*

---

## Problemas comunes y desinstalación

Corre el diagnóstico integrado para ver exactamente qué falta y cómo arreglarlo:

```bash
npx siase-mcp doctor
```

Casos frecuentes:

- **«Abre SIASE en tu navegador con la extensión activa y el MCP habilitado en ajustes»:** asegúrate de tener Chrome/Brave/Edge abierto con Oh My SIASE y el interruptor de MCP encendido en **Perfil → Detalles → Ajustes**.
- **«Abre tu Horario / Kardex / Calificaciones en SIASE una vez para sincronizar»:** la extensión no hace descargas en segundo plano por su cuenta; abre esa pestaña en SIASE una vez para guardar los datos en caché local.
- **El navegador no lanza el host:** vuelve a ejecutar `npx siase-mcp install --extension-id <ID>` verificando que el ID coincida con el que aparece en `brave://extensions` o `chrome://extensions`, y reinicia el navegador.

Para eliminar por completo los manifiestos del navegador y la carpeta `~/.siase-mcp`:

```bash
npx siase-mcp uninstall
```

---

## English summary

`siase-mcp` is a local, read-only Model Context Protocol (MCP) server for UANL students using the **Oh My SIASE** browser extension. It bridges local AI clients (Claude Desktop, Gemini CLI, Codex, Cursor) to cached SIASE data via Chrome Native Messaging and a token-authenticated local socket. Your data never leaves your computer: `siase-mcp` performs no HTTP requests, stores no passwords or cookies, has no telemetry, and exposes no write actions. Run `npx siase-mcp install --extension-id <ID>` to set up, `npx siase-mcp doctor` to verify, `npx siase-mcp log` to audit tool calls, and `npx siase-mcp uninstall` to remove all local files.
