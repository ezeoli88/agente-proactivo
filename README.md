# Agente Proactivo

App de escritorio para **Windows** (**Tauri v2 + Bun**) con un único bot orquestador esférico animado que vigila tus repositorios y Pull Requests de GitHub vía `gh`, delega tareas a CLIs locales (`claude`, `codex`, `agy`, `opencode`) en hilos paralelos (con descubrimiento dinámico de modelos disponibles desde cada CLI) y expone una API HTTP + WebSocket preparada para conectarse desde Android vía **Tailscale**.

## Arquitectura

```text
agente-proactivo/
├── packages/
│   └── shared/       # Tipos compartidos, catálogo de proveedores/modelos/esfuerzo y protocolo WS
└── apps/
    ├── daemon/       # Servidor Bun (HTTP + WebSocket :3742) · bun:sqlite · Poller gh ETag · Runner CLIs
    └── desktop/      # Tauri v2 (Windows System Tray + Toasts) · React 19 + Vite
```

- **Orquestador central:** la esfera animada y su píldora con nombre editable flotan arriba sobre el chat principal.
- **Panel derecho (`Hilos` / `Contexto`):** lista de hilos lanzados por el orquestador; al hacer clic en **Ver** se abre el chat propio de ese hilo dentro del panel derecho (`--resume <session_id>`) con selector independiente de proveedor, modelo y esfuerzo.
- **Seguridad en Windows:** los subprocesos corren ocultos (`windowsHide` / `CREATE_NO_WINDOW`), las tareas de código se aíslan con `git worktree`, y las acciones de escritura (`gh pr merge`, etc.) requieren aprobación explícita contra una allowlist.

## Requisitos en Windows

1. [Bun](https://bun.sh/) (`bun --version`)
2. [Rust](https://rustup.rs/) + MSVC Build Tools (solo para compilar Tauri v2 en Windows)
3. [GitHub CLI (`gh`)](https://cli.github.com/) autenticado con `gh auth login`
4. Al menos una CLI de IA instalada en tu `PATH`: `claude` (Claude Code), `codex`, `agy` (Antigravity CLI) u `opencode`

## Cómo correrlo en local

```bash
# 1. Instalar dependencias del monorepo
bun install

# 2. Terminal 1 — Levantar el daemon Bun (:3742)
bun run dev:daemon

# 3. Terminal 2 — Abrir la app de escritorio Tauri v2 (o solo web con bun run dev:web)
bun run dev:desktop
```

> **Modo demo sin CLIs instaladas:** puedes arrancar el daemon con `AGENTE_DEMO_MODE=1 bun run dev:daemon` para probar hilos y notificaciones sin ejecutar CLIs externas.

## Acceso remoto desde Android vía Tailscale

1. Instala y activa **Tailscale** en tu PC con Windows.
2. En la app, abre **Ajustes** (ícono de engranaje arriba a la derecha) y activa **Tailscale (acceso remoto Android)**.
3. Copia el JSON de emparejamiento (`url`, `wsUrl`, `token`). Las conexiones desde `127.0.0.1` funcionan directo; cualquier conexión remota desde tu Tailnet exige el token `Bearer`.

## Misiones persistentes

Entrá en **Hilos → Misiones → Nueva misión** en la PC o en Android. Desde **Vida** también podés elegir **Misión** en un objetivo activo. Indicá el resultado y cómo comprobarlo. **Generar plan** pide una propuesta al modelo de validación. También podés escribir las etapas a mano o pedirle al chat «Creá una misión para preparar la próxima versión».

1. Revisá el borrador. Podés ajustar hasta 12 etapas, sus criterios y las dependencias de etapas anteriores. Elegí el modelo y el esfuerzo para cada rol.
2. Para trabajar con código, elegí un repositorio vigilado con una ruta local. **Iniciar misión** crea un worktree desde el último commit local de HEAD. El detalle muestra la carpeta y la rama. Los cambios sin confirmar de tu carpeta principal quedan fuera. Si falla la creación, la misión se bloquea. Sin repositorio, cada misión recibe una carpeta independiente dentro del directorio de datos del daemon.
3. Las etapas se ejecutan en orden. Seguí el avance y abrí los hilos de **Historial y evidencias**. La validación de cada etapa actualiza el progreso del objetivo vinculado. El objetivo conserva su propio estado.
4. Podés pausar, reanudar con instrucciones adicionales o cancelar. SQLite conserva el historial y los archivos quedan en la carpeta de trabajo. Si el daemon se reinicia durante una ejecución, revisá el último intento antes de reanudar la fase interrumpida. El agente comprueba el presupuesto y los cupos de hilos antes de ejecutar.

### Verificación y entrega de código

Cuando elegís un repositorio con clon local, podés activar **Verificar automáticamente al terminar las etapas** antes de iniciar la misión. También podés usar **Ejecutar verificación** desde el detalle al terminar la revisión. Sin esa verificación, una misión de código queda pendiente. El modo demo y las revisiones independientes no publican entregas.

Koda conserva el estado local de Git en referencias de respaldo cuando encuentra cambios sin confirmar. Captura el contenido del worktree con un índice temporal, muestra los archivos y el diff respecto al inicio de la misión y ejecuta `git diff --check`. Para las pruebas crea un repositorio temporal independiente, sin remoto, con los archivos de esa versión. Al terminar comprueba que el contenido versionado conserve los cambios verificados.

| Proyecto en la raíz | Comprobaciones detectadas |
| --- | --- |
| JavaScript o TypeScript | Scripts `typecheck`, `test` y `build` o `build:web` de Bun, npm o pnpm |
| Rust | `cargo test` y `cargo build` |
| Go | `go test ./...` y `go build ./...` |
| Python con pytest | `python -m pytest -q` con `pytest.ini` o `pyproject.toml` y carpeta `tests` |

Usá esta opción en repositorios de confianza. La copia temporal aísla los archivos de trabajo, pero los scripts corren con los permisos de tu usuario y pueden acceder a la red. La instalación de dependencias de JavaScript usa el archivo de bloqueo compatible y omite los scripts de instalación. Cada comando tiene un límite de tres minutos. El panel conserva el resultado, la duración y un extracto de la salida. Si falta una comprobación compatible o falla un comando, la entrega queda bloqueada. Podés pedir una corrección o volver a verificar.

1. Con la verificación aprobada, revisá el diff. La vista muestra hasta 64 KiB. Revisá cualquier parte omitida en el worktree y comprobá que no haya credenciales. El filtro de archivos sensibles es parcial.
2. Elegí la rama de destino y editá el título y la descripción. **Preparar commit y PR** crea un commit local en una rama nueva y conserva el borrador del PR en la PC.
3. Para publicar necesitás un remoto `origin` de GitHub que coincida con el repositorio vigilado, una identidad Git configurada y `gh` autenticado. Confirmá el destino y el commit y elegí **Publicar en GitHub**. Koda comprueba de nuevo la versión, sube la rama y crea un PR en borrador sin hacer merge.
4. **Rechazar** conserva el commit local. Si el envío de la rama ya terminó y falló el PR, la rama remota queda disponible. Podés volver a aprobar para que Koda compruebe si el PR ya existe antes de intentar crearlo.

### Autocorrección y memoria de soluciones

En **Hilos → Misiones**, activá la verificación en el borrador de una misión de código. Elegí esperar tu indicación o permitir una o dos autocorrecciones. Cada intento vuelve al ejecutor con el diagnóstico y pasa por revisión, validación y verificación. El límite es por misión y se conserva al reiniciar. Los reintentos del revisor mantienen su propio límite. Si agotás los intentos, podés inspeccionar la salida y pedir una corrección manual.

Koda solo intenta corregir fallos de formato de Git, tipos, pruebas o compilación. Los tiempos de espera, interrupciones, problemas de instalación y bloqueos previos a los comandos requieren intervención. Si desaparece el comando que había fallado, la entrega queda bloqueada.

**Memoria de soluciones** muestra hasta 40 diagnósticos y resúmenes locales por repositorio. Koda aprende después de verificar cambios distintos que vuelven a superar el comando que falló. Puede incluir hasta tres antecedentes relacionados como contexto del ejecutor. Los extractos pasan por un filtro parcial de secretos. **Olvidar** retira la solución de las búsquedas futuras y mantiene el historial de la misión.

## Revisión cruzada

Cada etapa usa sesiones independientes. El ejecutor produce una entrega, el revisor la contrasta con el criterio y el validador comprueba los resultados. El revisor debe usar otro proveedor que el ejecutor y el validador. Estos dos últimos pueden compartir proveedor. Para revisar o validar se usan los modos de lectura o planificación de Claude, Codex o Antigravity. OpenCode está disponible como ejecutor. Necesitás las CLI elegidas instaladas y autenticadas. Cada turno puede consumir presupuesto.

Si un modelo pide cambios concretos, la misión corrige y vuelve a revisar hasta dos veces por etapa. Un bloqueo, un error de la CLI o una respuesta sin evidencia requieren intervención. En modo demo las entregas son simuladas.

Para una segunda opinión sobre trabajo anterior, abrí un hilo terminado y tocá **Revisión cruzada**. El revisor recibe el pedido y un extracto de la última respuesta. Si hay un worktree aislado del agente, puede inspeccionarlo. Esta revisión independiente deja sus hallazgos en Misiones y conserva el hilo original.

## Mini esfera de Windows

En la app de escritorio, abrí **Ajustes → Mini esfera flotante → Mostrar** o elegí **Mostrar u ocultar esfera** en la bandeja de Windows. La app recuerda la visibilidad. Arrastrá la barra debajo de la esfera para moverla. Un clic abre los accesos al chat, Misiones, una hora de concentración y el resumen del día. **Esc** pliega el menú.

Soltá hasta tres archivos y escribí el pedido. Antes de pulsar **Enviar**, elegí si querés compartir nombres y texto UTF-8 (hasta 8 KiB en total) o solo las rutas locales. El mensaje queda guardado en el chat y se procesa con el proveedor configurado. Las rutas solo sirven si el agente tiene acceso a esos archivos en la misma máquina.

## Proactividad

Abrí el panel derecho y elegí **Proactividad** en la PC o en Android. El daemon de la PC conserva las reglas, los compromisos y los avisos en SQLite. Tiene que estar encendido para procesar eventos.

### Oportunidades

En **Proactividad → Reglas → Oportunidades** podés ver patrones de los últimos 45 días o pedir un análisis con **Buscar patrones**. El análisis se realiza en la PC sin llamar a un modelo.

- Cuando anotás una tarea equivalente en tres días distintos, Koda propone un horario semanal, de lunes a viernes o diario según el historial. Al activarlo, el horario crea un pendiente en el Inbox sin invocar al orquestador.
- Al agregar tres mensajes distintos de un remitente de Gmail al Inbox, Koda puede sugerir una regla para ese remitente exacto.
- Después de tres fallos de CI de distintas revisiones del mismo repositorio, puede sugerir crear pendientes de investigación. Las notificaciones repetidas del mismo PR y commit cuentan una vez.

Cada propuesta muestra su motivo y tres fechas. **Crear borrador** guarda la automatización en pausa. Activá los horarios en **Vida** y las reglas en **Proactividad** después de revisarlas. **Descartar** evita que se repita la propuesta. Las tareas creadas por una regla o un horario quedan fuera del análisis.

### Reglas

Pedile al chat «Cuando llegue un correo que contenga factura, agregá al Inbox una revisión para dentro de 24 horas». El chat guarda un borrador pausado. También podés elegir un ejemplo o crear una regla desde el panel. Usá **Editar y probar** para simularla sin modificar el Inbox. Activala cuando el resultado sea el esperado.

| Origen | Eventos |
| --- | --- |
| Gmail | Mensajes nuevos en la búsqueda configurada, hasta 12 por sincronización |
| Calendar | Próximas reuniones, superposiciones y reuniones terminadas en la última hora |
| GitHub | Fallos de CI, cambios solicitados, comentarios de revisión y PR listos para integrar |
| Inbox | Vencimientos de pendientes o compromisos |

Una regla puede avisar, crear un pendiente, iniciar un seguimiento local o crear una misión. Un vencimiento solo admite avisos para evitar bucles. El filtro busca texto en el título y los detalles sin distinguir mayúsculas ni tildes. Usá `{titulo}` y `{detalle}` en la plantilla. Cada evento se procesa una vez por regla. El intervalo mínimo descarta coincidencias demasiado seguidas y el historial muestra el resultado.

### Misiones por eventos y seguimiento de PR

1. En **Proactividad → Reglas** elegí **Crear una misión** o el ejemplo **Atender revisiones de PR** o **Reparar CI en un PR**. Para GitHub, agregá primero el repositorio y su ruta local en **Contexto**. Indicá `organización/repo#123` para seguir un PR concreto. Si omitís el número, se observa el último PR abierto.
2. Definí el criterio de éxito y usá **Simular sin ejecutar**. Por defecto, la regla deja un borrador en **Hilos → Misiones**. Para permitir ejecuciones automáticas, elegí ese modo y pulsá **Autorizar inicio automático**. Los agentes consumen presupuesto y las pruebas de código se ejecutan con los permisos de tu PC. Activá esta opción solo en repositorios de confianza.
3. Gmail y Calendar generan informes de solo lectura. Para comenzar automáticamente desde Gmail se requiere un remitente exacto. El filtro compara la dirección declarada y no autentica la identidad del remitente.
4. Las reglas de código trabajan sobre PR abiertos del mismo repositorio. Koda comprueba la rama y el commit antes de crear el worktree. Revisa los comentarios generales, las revisiones y hasta 50 comentarios de línea recientes. La primera lectura establece una referencia para detectar cambios posteriores. La misión recibe hasta cinco observaciones recientes. Los comentarios de autores sin asociación de propietario, miembro o colaborador requieren revisión manual.
5. Si otra misión ya trabaja en ese PR, se alcanzó el presupuesto o ya hubo tres inicios por regla en la última hora, Koda guarda un borrador. La pausa global detiene las automatizaciones. Podés pausar una regla para detener nuevos inicios y controlar las misiones en curso desde su detalle.
6. Tras aprobar las pruebas, Koda prepara un commit local. Inspeccioná el diff, el repositorio, el PR y la rama. **Actualizar PR en GitHub** requiere autorización para esa versión y se bloquea si el PR cambió o se cerró. Actualiza la rama original sin crear otro PR, publicar respuestas ni hacer merge.

### Compromisos

El agente propone seguimientos a partir de frases como «Mañana le mando el informe a las 15» y de correos que requieren respuesta. Revisá la fecha y elegí **Seguir** o **Ignorar**. También podés iniciar un compromiso manual. Cada seguimiento activo comparte su estado con una tarea del Inbox. La fecha predeterminada es de 24 horas para las promesas y de tres días para esperar respuestas.

**Buscar promesas en Enviados** es opcional y amplía la consulta de Gmail a 12 enviados recientes de los últimos siete días. El conector revisa hasta 12 hilos activos por sincronización en turnos rotativos. Para cerrar un seguimiento de respuesta exige un mensaje posterior en el mismo hilo y en la dirección esperada, o una respuesta confirmada por el agente. Las entregas se marcan a mano. La detección depende de los datos que devuelva el conector.

### Concentración y avisos

Podés usar un temporizador, horas de silencio en la zona horaria de la PC o reuniones de Calendar. El agente sigue trabajando. Al terminar el silencio, entrega el aviso pendiente o un resumen si hay varios. El chat mantiene las tarjetas originales. Por defecto pasan los fallos de CI y los vencimientos de prioridad alta. Podés cambiarlo en **Avisos**.

Con el aprendizaje activo, dos valoraciones de «Prefería verlo después», postergaciones o descartes de una categoría hacen que sus avisos se agrupen cada media hora. **Útil** restablece la entrega inmediata de esa categoría. La pausa global del agente sigue deteniendo el trabajo.

En Android, tocá el aviso para consultar detalles. Según el caso podés marcar **Hecho**, posponer una hora, agregar al Inbox, ignorar, aprobar o rechazar. Para acciones externas la app muestra los datos y solicita confirmación. Requiere conexión al daemon vinculado. Un aviso ya resuelto o con fecha modificada queda sin efecto.

## Plan diario y rendimiento

En **Vida** o **Hilos** abrí **Plan diario** para ver hoy o mañana en la hora local de la PC. Koda usa el último calendario sincronizado, los pendientes del Inbox y los objetivos activos. Agrupa los intervalos de reuniones superpuestas para reservarlos una sola vez. Los eventos de día completo aparecen como avisos. Si falta la sincronización, el plan puede incluir horarios ya ocupados.

- **Horario** permite ajustar la jornada, la duración de tareas y objetivos y las pausas. Los valores iniciales son de 9 a 18, 30 minutos por pendiente, 45 por objetivo y 5 de pausa.
- El plan propone primero lo vencido, lo que vence en el día y las prioridades altas. Lo que no entra queda en **Sin hueco**. **Duración** cambia la estimación de ese elemento. **Omitir este día** es reversible. **Hecho** sí completa el pendiente real.
- La propuesta se recalcula al abrirla y cuando cambian los datos. Solo es una vista local, sin reservas ni escrituras en Calendar. El mismo pendiente puede aparecer en ambos días hasta que se complete.

**Rendimiento** permite comparar hoy, los últimos 7 días o los últimos 30. Tocá una barra para consultar ese día. Las cifras por modelo cuentan ejecuciones terminadas, con los errores e interrupciones por separado. Una ejecución correcta significa que la herramienta terminó correctamente. Las entregas de código tienen su propia verificación. Los totales de coste y tokens incluyen solo lo informado por las herramientas. Se excluyen las trazas nuevas marcadas como simulación. Las trazas anteriores a esta versión carecen de ese indicador.

El ahorro de tiempo es opcional. Indicá cuántos minutos estimás ahorrar por misión completada en **Rendimiento**. La cifra se multiplica por las misiones completadas del período y cada secuencia terminada cuenta una vez. Usá cero para desactivarla.

### Selección adaptativa de modelos

Activala en **Rendimiento** para las misiones nuevas y los hilos que delegue el orquestador. También podés elegirla para una misión concreta. Se mantienen los proveedores de cada rol. La elección tiene en cuenta la complejidad, los errores y el coste medio por ejecución de los hilos de los últimos 30 días. Da más peso al coste cuando queda hasta un 20 % del presupuesto diario. Si no hay un modelo del catálogo con al menos tres ejecuciones y un éxito, conserva el elegido y adapta el esfuerzo. Los costes ausentes no equivalen a un coste cero. La decisión aparece en el historial de la misión.

### Misiones entre repositorios

1. Agregá en **Contexto** los repositorios con sus rutas locales. Usá raíces de clones Git independientes y de confianza.
2. En **Misiones → Nueva misión** marcá **Coordinar varios repositorios**, indicá el objetivo y asigná el trabajo de cada repositorio en orden. Se admiten de dos a cinco. **Guardar secuencia** crea los borradores sin ejecutar nada.
3. En el primer borrador revisá los proveedores, las tareas y el límite de autocorrecciones por repositorio. **Iniciar secuencia** autoriza la ejecución y las pruebas locales en ese orden. Los scripts de cada repositorio usan los permisos de la PC.
4. Cada paso usa su propio worktree. El siguiente recibe el resumen, la evidencia del ejecutor, la lista de archivos modificados y los nombres de las comprobaciones superadas. Si falla la verificación, la secuencia espera la corrección. Podés pausar la misión activa o cancelarla junto con las que faltan.
5. La verificación es individual por repositorio. Las pruebas de integración entre proyectos requieren que los repositorios las incluyan. Las entregas dependientes fijan la versión verificada del paso anterior. Si necesitás cambiarla, iniciá una secuencia nueva. Para publicar hay que verificar todos los pasos y autorizar cada commit por separado. Las publicaciones en distintos repositorios son independientes.

## Aprendizaje de preferencias

En **Memoria → Preferencias → Configurar** podés fijar el estilo de las respuestas y los valores habituales de tus pendientes. El aprendizaje empieza desactivado. Al activarlo en un dispositivo, Koda observa las interacciones nuevas en los clientes vinculados a ese mismo daemon.

- En el chat principal, pedidos completos como «Prefiero respuestas breves», «No uses emojis» o «Respondeme en inglés» ajustan el estilo. Koda reconoce frases concretas sobre extensión, formato, idioma, tono y emojis. El pedido del turno tiene prioridad. Una preferencia fijada manualmente se cambia desde el panel.
- Dos correcciones coincidentes, por ejemplo «Más corto», producen una sugerencia. En **Vida** y **Plan diario**, elegir la misma prioridad o duración en tres pendientes distintos de un área también genera una propuesta. Un valor distinto reinicia el conteo de esa opción.
- **Aplicar** activa la sugerencia. La prioridad funciona como valor inicial de los pendientes nuevos. La duración por área se usa antes que la duración general del plan. Una elección específica para el pendiente siempre se respeta.
- **Pausar aprendizaje** mantiene lo que está en uso. **Descartar** y **Olvidar** quitan la opción y su evidencia. **Borrar preferencias** requiere confirmación, desactiva el aprendizaje y vacía el perfil.

El perfil se guarda en la base local del daemon. Conserva categorías, valores, origen, fecha, conteos e identificadores de pendientes para distinguir ejemplos. Las instrucciones de estilo activas acompañan las consultas al modelo. El historial del chat, los archivos de memoria y Dreaming se administran por separado. Las preferencias no conceden permisos de ejecución.

## Tests y verificación

```bash
bun run test
bun run typecheck
bun run build:web
```
