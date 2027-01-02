import type { MsgKey } from "./en";

/**
 * Spanish catalog. Typed as `Record<MsgKey, string>` so the compiler
 * enforces parity with the English catalog (every key, no extras).
 */
export const es: Record<MsgKey, string> = {
  // App / navigation
  "app.name": "InstaAnalyzer",
  "app.tagline": "Analítica local-first de seguidores y privacidad",
  "nav.dashboard": "Panel",
  "nav.relationships": "Relaciones",
  "nav.snapshots": "Instantáneas",
  "nav.movement": "Movimiento",
  "nav.tracking": "Seguimiento",
  "nav.operations": "Operaciones",
  "nav.privacy": "Listas de privacidad",
  "nav.blocked": "Bloqueados",
  "nav.accounts": "Cuentas",
  "nav.browser": "Navegador",
  "nav.settings": "Ajustes",
  "nav.primary": "Navegación principal",
  "nav.more": "Más",
  "nav.moreMenu": "Más secciones",

  // Session gate
  "gate.title": "Sesión requerida",
  "gate.body":
    "Este panel necesita un token de sesión que se genera cada vez que arranca el servidor local. Abre la aplicación desde tu terminal:",
  "gate.hint":
    "Tu navegador abrirá el panel con el token. Las credenciales de Instagram nunca entran en esta herramienta.",
  "gate.tryAgain": "Lo abrí — recargar",
  "gate.revokedTitle": "Acceso revocado",
  "gate.revokedBody":
    "El host revocó el acceso de este dispositivo. Escanea un nuevo código de emparejamiento para reconectarte.",
  "gate.revokedHint":
    "El host puede volver a emparejar este dispositivo desde la pantalla de Acceso remoto.",

  // Common
  "common.loading": "Cargando…",
  "common.retry": "Reintentar",
  "common.cancel": "Cancelar",
  "common.confirm": "Confirmar",
  "common.save": "Guardar",
  "common.delete": "Eliminar",
  "common.close": "Cerrar",
  "common.dismiss": "Descartar",
  "common.create": "Crear",
  "common.edit": "Editar",
  "common.search": "Buscar…",
  "common.all": "Todas",
  "common.previous": "Anterior",
  "common.next": "Siguiente",
  "common.pageOf": "Página {page} de {pages}",
  "common.selected": "{count} seleccionados",
  "common.updatedAt": "Actualizado {when}",
  "common.capturedAt": "Capturado {when}",
  "common.error": "Algo salió mal",
  "common.dataStale":
    "Este dato fue capturado {when} — puede estar desactualizado. Vuelve a obtenerlo del navegador para actualizarlo.",

  // Dashboard
  "dash.title": "Resumen",
  "dash.latestSnapshot": "Última instantánea",
  "dash.recentSnapshots": "Instantáneas recientes",
  "dash.recentOperations": "Operaciones recientes",
  "dash.noData": "Aún no hay datos",
  "dash.noDataBody":
    "Obtén tus listas de seguidores y seguidos desde el navegador para empezar a ver tus relaciones.",
  "dash.quickActions": "Acciones rápidas",
  "dash.followers": "Seguidores",
  "dash.following": "Seguidos",
  "dash.mutual": "Mutuos",
  "dash.notFollowingBack": "No te siguen de vuelta",
  "dash.fans": "Fans",

  // Relationships
  "rel.title": "Relaciones",
  "rel.fetchButton": "Obtener seguidores y seguidos",
  "rel.viewLabel": "Vista de relaciones",
  "rel.view.followers": "Seguidores",
  "rel.view.following": "Seguidos",
  "rel.view.notFollowingBack": "No te siguen de vuelta",
  "rel.view.fans": "Fans",
  "rel.view.mutual": "Mutuos",
  "rel.searchPlaceholder": "Buscar nombre de usuario o nombre…",
  "rel.sort.username": "Nombre de usuario",
  "rel.sort.profileId": "ID de perfil",
  "rel.order.asc": "Ascendente",
  "rel.order.desc": "Descendente",
  "rel.column.profile": "Perfil",
  "rel.column.relationship": "Relación",
  "rel.column.lastSeen": "Visto",
  "rel.rel.mutual": "Mutuo",
  "rel.rel.fan": "Fan",
  "rel.rel.notFollowingBack": "No sigue de vuelta",
  "rel.rel.none": "Sin relación",
  "rel.selectAll": "Seleccionar todos ({count} en la vista)",
  "rel.selectAllMatching": "Seleccionar los {count} que coinciden",
  "rel.deselectAll": "Limpiar selección",
  "rel.selectVisible": "Seleccionar visibles",
  "rel.prepareUnfollow": "Preparar dejar de seguir",
  "rel.prepareRemoveFollower": "Preparar eliminar seguidor",
  "rel.saveAsList": "Guardar como lista",
  "rel.empty": "No hay perfiles en esta vista",
  "rel.emptyBody": "Prueba otra búsqueda o obtén datos nuevos desde el navegador.",
  "rel.selected": "Se seleccionaron {count} perfiles que coinciden",
  "rel.openOnInstagram": "Abrir en Instagram",

  // Operations
  "ops.title": "Operaciones",
  "ops.column.operation": "Operación",
  "ops.column.type": "Tipo",
  "ops.column.status": "Estado",
  "ops.column.verification": "Verificación",
  "ops.column.progress": "Progreso",
  "ops.column.updated": "Actualizado",
  "ops.type.UNFOLLOW_ACCOUNT": "Dejar de seguir",
  "ops.type.REMOVE_FOLLOWER": "Eliminar seguidor",
  "ops.type.HIDE_STORY_FROM_ACCOUNT": "Ocultar historia",
  "ops.type.HIDE_STORY_FROM_SELECTION": "Ocultar historias (selección)",
  "ops.type.SHOW_STORY_TO_ACCOUNT": "Mostrar historia",
  "ops.type.SHOW_STORY_TO_SELECTION": "Mostrar historias (selección)",
  "ops.type.APPLY_CLOSE_FRIENDS_SELECTION": "Amigos cercanos (selección)",
  "ops.type.BLOCK_ACCOUNT": "Bloquear",
  "ops.type.UNBLOCK_ACCOUNT": "Desbloquear",
  "ops.status.draft": "Borrador",
  "ops.status.ready": "Listo",
  "ops.status.awaiting_confirmation": "Esperando confirmación",
  "ops.status.awaiting_user_action": "Esperando tu acción",
  "ops.status.running": "En curso",
  "ops.status.paused": "Pausada",
  "ops.status.completed": "Completada",
  "ops.status.partially_completed": "Completada parcialmente",
  "ops.status.failed": "Fallida",
  "ops.status.cancelled": "Cancelada",
  "ops.status.unsupported": "No compatible",
  "ops.ver.unverified": "Sin verificar",
  "ops.ver.user_confirmed": "Confirmado por ti",
  "ops.ver.externally_verified": "Verificado externamente",
  "ops.progress": "{done} de {total} objetivos",
  "ops.confirmPrompt":
    "¿Confirmar la preparación de {count} acciones? Nada se automatiza: completarás cada acción en Instagram tú mismo y luego lo marcarás aquí.",
  "ops.userGuidedNote":
    "Completa cada acción en Instagram (dejar de seguir / eliminar seguidor) y luego márcala como hecha o fallida abajo. Solo se registra tu propia confirmación; nada se asume ni se inventa.",
  "ops.item.done": "Hecho",
  "ops.item.failed": "Falló",
  "ops.item.verifiedInWindow": "Lo revisé en la ventana y funcionó",
  "ops.execute.title": "Ejecución en el navegador",
  "ops.execute.consent":
    "Esto ejecuta la acción en tu propia ventana de navegador visible: una cuenta a la vez y a ritmo humano. Mantienes el control y puedes detenerla en cualquier momento. Cada acción se comprueba después de realizarse, y si Instagram muestra un desafío de seguridad la ejecución se pausa para que la revises.",
  "ops.execute.button": "Ejecutar en el navegador",
  "ops.execute.starting": "Iniciando…",
  "ops.execute.resume": "Reanudar ejecución",
  "ops.execute.stop": "Detener ejecución",
  "ops.execute.stopping": "Deteniendo…",
  "ops.execute.cancel": "Cancelar operación",
  "ops.execute.stopped": "La ejecución se detuvo antes de terminar:",
  "ops.execute.progress": "{done} de {total} acciones",
  "ops.backToList": "Todas las operaciones",
  "ops.empty": "Aún no hay operaciones",
  "ops.emptyBody":
    "Selecciona perfiles en Relaciones y luego prepara una operación de dejar de seguir o eliminar seguidor.",
  // Aplicación de Amigos cercanos: la diferencia al confirmar (punto 4 del ADR 0015)
  // y la consecuencia de una selección vacía (una lista vacía limpia la lista de la plataforma).
  "ops.cfPreviewKnown": "Comparado con tu lista de Amigos cercanos de la última instantánea:",
  "ops.cfPreviewKept": "{count} conservados",
  "ops.cfPreviewAdded": "{count} añadidos",
  "ops.cfPreviewRemoved": "{count} eliminados",
  "ops.cfPreviewRemovedNames": "Serán eliminados",
  "ops.cfPreviewRemovedMore": "…y {count} más",
  "ops.cfPreviewUnknown":
    "Tu última instantánea no incluía la lista de Amigos cercanos, así que la membresía actual es desconocida: la ejecución leerá la página en vivo y la reconciliará con esta selección.",
  "ops.emptyCloseFriends":
    "Esta selección está vacía — aplicarla elimina a todos de tu lista de Amigos cercanos.",
  "ops.notFound": "Operación no encontrada",

  // Privacy
  "priv.title": "Listas de privacidad y audiencias",
  "priv.newList": "Nueva lista",
  "priv.column.name": "Lista",
  "priv.column.kind": "Tipo",
  "priv.column.updated": "Actualizado",
  "priv.kind.story_exclusion": "Exclusión de historias",
  "priv.kind.story_inclusion": "Inclusión de historias",
  "priv.kind.close_friends": "Amigos cercanos",
  "priv.name": "Nombre",
  "priv.kind": "Tipo",
  "priv.description": "Descripción (opcional)",
  "priv.members": "Miembros",
  "priv.noMembers": "Esta lista no tiene miembros",
  "priv.removeMember": "Quitar {name} de la lista",
  "priv.saveChanges": "Guardar cambios",
  "priv.unsavedChanges": "Cambios sin guardar",
  "priv.membersMore": "…y {count} más",
  "priv.useAsMembers": "Usar estos como miembros",
  "priv.addMembers": "Añadir personas",
  "priv.deleteList": "Eliminar lista",
  "priv.deleteBody": "¿Eliminar esta lista? Los perfiles en sí no se ven afectados.",
  "priv.preview": "Previsualizar selección",
  "priv.previewResult": "{count} perfiles en esta selección",
  "priv.source": "Origen",
  "priv.source.privacy_list": "Otra lista",
  "priv.source.all_followers": "Todos los seguidores (última instantánea)",
  "priv.source.all_following": "Todas las personas que sigues (última instantánea)",
  "priv.source.close_friends": "Close Friends actuales (última instantánea)",
  "priv.sourceList": "Lista",
  "priv.picker.view": "Elegir de",
  "priv.picker.empty": "Ningún perfil coincide — prueba otra búsqueda o vista.",
  "priv.picker.oneWay": "No te sigue de vuelta",
  "priv.picker.selectAll": "Seleccionar todos ({count} en la vista)",
  "priv.picker.hint": "Opcional — elige los miembros a incluir, o añádelos después desde la lista.",
  "priv.picker.editHint":
    "Marca una fila para añadir a esa persona y desmárcala para quitarla — se guarda con Guardar cambios.",
  "priv.apply": "Aplicar",
  "priv.applying": "Aplicando…",
  "priv.applyStarted": "Iniciada — observa la ventana del navegador",
  "priv.applyNoMembers": "Esta lista aún no tiene miembros — añade algunos antes de aplicarla.",
  "priv.applyOpTitle": "Ocultar historias a “{name}”",
  "priv.applyNote":
    "Aplicar oculta tus historias a cada miembro en la página de ajustes de Instagram 'Ocultar historia a', en tu navegador visible: una persona a la vez, a ritmo humano. Tú la inicias y puedes detenerla cuando quieras; no se puede ocultar a quien no te sigue.",
  "priv.applyInclusionOpTitle": "Mostrar historias a «{name}»",
  "priv.applyInclusionNote":
    "Al aplicar, el navegador reconcilia la página 'Hide story from' de Instagram: se ocultan TODAS tus historias a todos los seguidores y se desmarcan los de esta lista, un cambio a la vez y a ritmo humano. El resultado se aplica a todas tus futuras historias, y no se puede incluir a quien no te sigue. Tú la inicias y puedes detenerla cuando quieras; las listas grandes de seguidores se completan en pasadas reanudables.",
  "priv.applyCfOpTitle": "Hacer de «{name}» tus Amigos cercanos",
  "priv.applyCfClearOpTitle": "Vaciar tu lista de Amigos cercanos",
  "priv.applyCfNote":
    "Al aplicar, el navegador reconcilia la página de ajustes de Amigos cercanos de Instagram en tu navegador visible: la página es una lista de casillas con las personas que sigues, y cada entrada se marca o desmarca hasta coincidir con esta lista, un cambio a la vez y a ritmo humano. Al terminar, tu lista de Amigos cercanos será exactamente estas personas — el resto se elimina, y eso cambia quién puede ver el contenido que compartiste con la audiencia de Amigos cercanos. Tú la inicias y puedes detenerla cuando quieras; las listas grandes se completan en pasadas reanudables.",
  "priv.applyCfEmptyNote":
    "Esta lista está vacía — aplicarla elimina a todos de tu lista de Amigos cercanos.",
  "priv.cfPoolNote":
    "La página de Amigos cercanos solo ofrece las personas que sigues: no se puede añadir a quien solo te sigue a ti, así que no se puede elegir. La plataforma limita la lista a 5.000 personas.",
  "priv.cfLimit":
    "Amigos cercanos se limita a {max} personas en Instagram y esta lista tiene {count} — quita {over} antes de aplicarla.",
  "priv.guidedNote":
    "Las listas de exclusión de historias se aplican automáticamente en tu navegador visible — tú inicias y puedes detenerlas en cualquier momento, nunca actúan solas. Las listas de inclusión se aplican reconciliando la página 'Hide story from' (ocultar a todos los seguidores y desmarcar a los incluidos). Las listas de Amigos cercanos se aplican reconciliando la página de Amigos cercanos hasta que coincida exactamente con la lista (una lista vacía la vacía).",
  "priv.empty": "Aún no hay listas",
  "priv.emptyBody":
    "Crea listas de personas a las que excluir — o incluir — de tus historias, o gestiona tus Amigos cercanos.",

  // Blocked (block / unblock — ADR 0023)
  "blocked.title": "Cuentas bloqueadas",
  "blocked.intro":
    "Bloquea seguidores o seguidos Recolectados — o escribe cualquier nombre de usuario — y desbloquea personas desde tu lista de bloqueados almacenada. Ambos se ejecutan en tu navegador visible, una cuenta a la vez, a un ritmo humano; tú inicias cada ejecución y puedes detenerla en cualquier momento.",
  "blocked.sync": "Sincronizar listas (incl. bloqueados)",
  "blocked.syncing": "Recolectando desde el navegador…",
  "blocked.syncProgress":
    "{followers} seguidores · {following} seguidos · {blocked} bloqueados hasta ahora",
  "blocked.lastCollected": "Última recolección {date}",
  "blocked.blockTitle": "Bloquear cuentas",
  "blocked.blockBody":
    "Elige personas de tus listas, o agrega nombres de usuario a mano. Bloquear es la acción más destructiva de la app: corta la relación en ambas direcciones — no pueden ver tu contenido ni enviarte mensajes, y tú no puedes ver el suyo ni enviarles mensajes. No son notificados, pero pueden notarlo.",
  "blocked.blockHint":
    "La ejecución abre cada perfil en tu navegador visible y lee el resultado — un cambio que no se aplica se reporta como fallido.",
  "blocked.blockSelected": "Bloquear seleccionados ({count})",
  "blocked.usernamesLabel": "O agrega nombres de usuario a mano",
  "blocked.usernamesPlaceholder": "usuario (sin @)",
  "blocked.usernamesAdd": "Agregar",
  "blocked.usernamesRemove": "Quitar @{name}",
  "blocked.unblockTitle": "Desbloquear cuentas",
  "blocked.unblockBody":
    "Desbloquear se ejecuta contra la página en vivo de cuentas bloqueadas — la lista almacenada abajo es solo la caché de este selector. Desbloquear NO restaura ningún seguimiento: la persona puede ver tu contenido público y volver a enviarte mensajes, pero tendría que seguirte de nuevo.",
  "blocked.unblockSelected": "Desbloquear seleccionados ({count})",
  "blocked.emptyStored": "Aún no hay nada almacenado como bloqueado",
  "blocked.emptyStoredBody":
    "Ejecuta «Sincronizar listas» para capturar la página de cuentas bloqueadas, luego elige personas aquí para desbloquear.",

  // Story viewing (experimental — ADR 0024)
  "nav.storyViewer": "Historias",
  "story.title": "Visor de historias",
  "story.intro":
    "Ve las historias de cuentas seleccionadas sin activar el acuse de recibo de Instagram, y descarga el contenido multimedia. Experimental — bajo tu propio riesgo.",
  "story.gateTitle": "La visualización de historias está desactivada",
  "story.gateBody":
    "Esta es una función experimental. Instagram registra una visualización cada vez que se abre una historia, y no existe un modo incógnito oficial. Esta función bloquea ese registro de visualización — una forma de evasión de la plataforma que Instagram puede detectar. Actívala solo si aceptas el riesgo para la cuenta.",
  "story.enable": "Activar la visualización de historias",
  "story.captureTitle": "Capturar historias",
  "story.captureBody":
    "Elige personas de tus listas, o añade nombres de usuario a mano. La ejecución abre el visor de historias de cada objetivo en tu navegador visible con el registro de visualización bloqueado, y descarga el contenido multimedia a una carpeta temporal.",
  "story.targetsLabel": "O añade nombres de usuario a mano",
  "story.targetsPlaceholder": "usuario (sin @)",
  "story.targetsAdd": "Añadir",
  "story.targetsRemove": "Quitar @{name}",
  "story.view": "Ver historias ({count})",
  "story.viewing": "Viendo historias…",
  "story.consentTitle": "Antes de ver historias",
  "story.consentConfirm": "Entiendo — ver historias",
  "story.viewerTitle": "Historias capturadas",
  "story.empty": "Aún no se han capturado historias",
  "story.emptyBody":
    "Captura historias arriba, luego deslízalas aquí y guarda lo que quieras conservar.",
  "story.save": "Guardar",
  "story.saveAll": "Guardar todo",
  "story.saveTitle": "Guardar en una carpeta",
  "story.saveBody":
    "El contenido multimedia se copia (no se mueve) a la carpeta que elijas. Usa el botón para abrir el selector de carpetas.",
  "story.chooseFolder": "Elegir carpeta…",
  "story.pickingFolder": "Abriendo diálogo…",
  "story.noFolderSelected": "Aún no se ha seleccionado ninguna carpeta",
  "story.saveFolderLabel": "Carpeta de destino",
  "story.saveFolderPlaceholder": "/ruta/absoluta/a/la/carpeta",
  "story.saveConfirm": "Guardar",
  "story.saved": "Guardado en {path}",
  "story.saveAllDone": "Se guardaron {saved} de {total} elementos en {path}.",
  "story.saveAllPartial": "Se guardaron {saved} de {total} elementos ({failed} fallidos).",
  "story.prev": "Historia anterior",
  "story.next": "Historia siguiente",
  "story.counter": "{current} de {total}",
  "story.byAuthor": "de @{author}",
  "story.authorLabel": "Autor de la historia",
  "story.unknownAuthor": "autor desconocido",
  "story.video": "vídeo",
  "story.image": "imagen",
  "story.blockedNote":
    "Registro de visualización bloqueado por el agente (mejor esfuerzo — no verificado externamente).",
  "story.delete": "Eliminar",
  "story.deleteAll": "Eliminar todo",
  "story.deleteTitle": "Eliminar historias capturadas",
  "story.deleteSingleBody":
    "¿Eliminar las {count} historias de @{author}? Esto no se puede deshacer. Las copias guardadas se conservan.",
  "story.deleteAllBody":
    "¿Eliminar las {count} historias capturadas? Esto no se puede deshacer. Las copias guardadas se conservan.",
  "story.deleteConfirm": "Eliminar",
  "story.deleted": "{count} historias eliminadas.",

  // Lectura silenciosa de MD (experimental — ADR 0025; spec `dm-reading`)
  "nav.dmViewer": "Mensajes directos",
  "dm.title": "Mensajes directos",
  "dm.intro":
    "Lee los hilos de Direct seleccionados sin activar el acuse de «Visto» de Instagram, y ve los mensajes capturados aquí. Experimental — bajo tu propio riesgo.",
  "dm.gateTitle": "La lectura de MD está desactivada",
  "dm.gateBody":
    "Esta es una función experimental. Instagram registra un acuse de «Visto» cada vez que se abre un hilo de Direct, y no existe un modo incógnito oficial. Esta función bloquea ese acuse — una forma de evasión de la plataforma que Instagram puede detectar. Actívala solo si aceptas el riesgo para la cuenta.",
  "dm.enable": "Activar la lectura de MD",
  "dm.scanTitle": "Descubrir hilos",
  "dm.scanBody":
    "Escanea tu bandeja de Direct de solo lectura — lista tus hilos sin abrir ninguno ni dejar acuse. Elige los hilos que quieres leer en silencio.",
  "dm.scan": "Escanear bandeja",
  "dm.scanning": "Escaneando…",
  "dm.rescan": "Volver a escanear",
  "dm.scanEmpty": "No se encontraron hilos",
  "dm.scanEmptyBody":
    "El escaneo de la bandeja no devolvió hilos. Inténtalo de nuevo, o comprueba que tu sesión tenga inicio de sesión.",
  "dm.selectThreads": "Selecciona los hilos a leer",
  "dm.selectAll": "Seleccionar todo",
  "dm.deselectAll": "Desseleccionar todo",
  "dm.read": "Leer seleccionados ({count})",
  "dm.reading": "Leyendo…",
  "dm.threadUnread": "sin leer",
  "dm.threadGroup": "grupo",
  "dm.noPreview": "(sin vista previa)",
  "dm.consentTitle": "Antes de leer MD",
  "dm.consentConfirm": "Entiendo — leer MD",
  "dm.viewerTitle": "Mensajes capturados",
  "dm.empty": "Aún no se han capturado mensajes",
  "dm.emptyBody":
    "Escanea tu bandeja y lee un hilo arriba; los mensajes capturados aparecerán aquí, agrupados por hilo.",
  "dm.threadLabel": "Hilo",
  "dm.messageCount": "{count} mensajes",
  "dm.delete": "Eliminar",
  "dm.deleteAll": "Eliminar todo",
  "dm.deleteTitle": "Eliminar mensajes capturados",
  "dm.deleteThreadBody":
    "¿Eliminar los {count} mensajes de este hilo? Esto no se puede deshacer.",
  "dm.deleteAllBody": "¿Eliminar los {count} mensajes capturados? Esto no se puede deshacer.",
  "dm.deleteConfirm": "Eliminar",
  "dm.deleted": "{count} mensajes eliminados.",
  "dm.noTimestamp": "sin marca de tiempo",
  "dm.mediaCard": "Medio",
  "dm.mediaUnavailable": "Vista previa no disponible — el medio se conserva solo durante esta sesión",
  "dm.reactionsLabel": "Reacciones",
  "dm.audioPlay": "Reproducir mensaje de voz",
  "dm.audioPause": "Pausar mensaje de voz",
  "dm.audioMessage": "Mensaje de voz",

  // Historias activas (escaneo de la bandeja — spec `story-tray-scan`)
  "nav.activeStories": "Historias activas",
  "tray.title": "Historias activas",
  "tray.intro":
    "Descubre qué personas que sigues tienen historias activas ahora mismo — leído de la bandeja de historias de tu inicio. Leer la bandeja no deja recibo: nunca dispara un registro de vista.",
  "tray.scan": "Escanear bandeja",
  "tray.scanning": "Escaneando…",
  "tray.rescan": "Volver a escanear",
  "tray.scannedAt": "Escaneado {date}",
  "tray.listTitle": "Personas con historias activas",
  "tray.empty": "Aún no hay escaneo",
  "tray.emptyBody":
    "Ejecuta un escaneo para ver qué personas que sigues tienen historias activas. El escaneo lee la bandeja de historias de tu inicio — nunca dispara un registro de vista.",
  "tray.noHits": "No se encontraron historias activas",
  "tray.noHitsBody":
    "El último escaneo no encontró historias de personas que sigues. Las historias expiran en unas 24 horas — vuelve a escanear para actualizar.",
  "tray.noMatches": "Ningún usuario coincide",
  "tray.noMatchesBody":
    "Ninguna historia activa coincide con tu búsqueda — prueba con otro nombre de usuario.",
  "tray.keptNote": "{kept} de {total} usuarios de la bandeja conservados — solo personas que sigues.",
  "tray.searchPlaceholder": "Buscar usuario…",
  "tray.selectTarget": "Seleccionar @{username} como objetivo de visualización",
  "tray.new": "NUEVA",
  "tray.seen": "Vista",
  "tray.selectAll": "Seleccionar todo",
  "tray.deselectAll": "Deseleccionar todo",
  "tray.viewSelected": "Ver seleccionadas ({count})",
  "tray.optInTitle": "La visualización de historias está desactivada",
  "tray.optInBody":
    "Ver historias requiere la opt-in experimental de visualización de historias. Actívala para pasar estos objetivos al visor — no se verá nada hasta que confirmes el consentimiento de la ejecución.",
  "tray.optInEnable": "Activar la visualización de historias",

  // Accounts
  "acc.title": "Cuentas",
  "acc.new": "Añadir cuenta",
  "acc.displayName": "Nombre para mostrar",
  "acc.username": "Usuario de Instagram (opcional)",
  "acc.usernameHint":
    "Mantiene las colecciones asociadas a la cuenta correcta. Déjalo vacío si no lo conoces.",
  "acc.column.name": "Nombre",
  "acc.column.username": "Instagram",
  "acc.column.created": "Creada",
  "acc.deleteConfirm": "¿Eliminar esta cuenta?",
  "acc.deleteBody":
    "Se eliminarán todas las instantáneas, listas y operaciones de esta cuenta. No se puede deshacer.",
  "acc.inUse":
    "Esta cuenta aún tiene datos ({details}). Confirma para eliminarla junto con todo lo asociado.",
  "acc.active": "Activa",
  "acc.empty": "Aún no hay cuentas",
  "acc.emptyBody": "Añade primero la cuenta de Instagram que quieres gestionar.",

  // Browser
  "brw.title": "Sesión del navegador",
  "brw.intro":
    "Un navegador visible con tu propio acceso a Instagram, en un perfil dedicado por cuenta. La aplicación nunca ve tu contraseña.",
  "brw.phase.closed": "Cerrado",
  "brw.phase.starting": "Iniciando",
  "brw.phase.active": "Activo",
  "brw.phase.restricted": "Restringido",
  "brw.phase.error": "Error",
  "brw.start": "Abrir sesión del navegador",
  "brw.close": "Cerrar sesión del navegador",
  "brw.note":
    "Tú mantienes el control: cada acción es visible en la ventana. Nada se oculta, se automatiza a tus espaldas ni se finge.",

  // Recolección desde el navegador (ruta rápida de datos)
  "brw.collect.title": "Actualización rápida de datos",
  "brw.collect.intro":
    "La aplicación lee tus listas de seguidores y seguidos directamente de este navegador: en minutos. La ventana permanece visible todo el tiempo; nada se oculta.",
  "brw.collect.button": "Obtener seguidores, seguidos y bloqueados",
  "brw.collect.refetch": "Volver a obtener (nueva instantánea)",
  "brw.collect.requiresLogin":
    "Primero inicia la sesión e inicia sesión en la ventana abierta, y luego obtén los datos.",
  "brw.collect.progress": "Obteniendo datos del navegador…",
  "brw.collect.done": "Instantánea creada: {followers} seguidores, {following} seguidos.",
  "brw.collect.doneOf":
    "Instantánea creada: {followers} de {followersTotal} seguidores, {following} de {followingTotal} seguidos.",
  "brw.collect.upToDate":
    "La última colección es reciente: no se creó una instantánea nueva. Vuelve a obtener si quieres datos frescos.",
  "brw.collect.state.running": "Leyendo listas…",
  "brw.collect.state.done": "Completado",
  "brw.collect.state.not_logged_in": "Sin sesión iniciada",
  "brw.collect.state.restricted": "Desafío de Instagram",
  "brw.collect.state.error": "Fallido",
  "brw.collect.counts": "{followers} seguidores · {following} seguidos · {blocked} bloqueados hasta ahora",
  "brw.collect.countsOf":
    "{followers} de {followersTotal} seguidores · {following} de {followingTotal} seguidos · {blocked} bloqueados hasta ahora",

  // Puerta del navegador (aviso previo a la acción: abre el navegador, inicia sesión, continúa)
  "brw.gate.title": "Se requiere la sesión del navegador",
  "brw.gate.body":
    "Esta acción se ejecuta en tu sesión visible del navegador. Ábrela e inicia sesión en la ventana — la acción continúa automáticamente cuando la sesión esté lista.",
  "brw.gate.open": "Abrir navegador",
  "brw.gate.opening": "Abriendo…",
  "brw.gate.starting": "Iniciando la sesión del navegador…",
  "brw.gate.loginRequired":
    "Inicia sesión en la ventana del navegador abierta — la acción continúa automáticamente cuando hayas iniciado sesión.",
  "brw.gate.restricted":
    "Instagram está mostrando un desafío de seguridad. Resuélvelo en la ventana del navegador abierta — la acción continúa automáticamente cuando la sesión vuelva a estar activa.",
  "brw.gate.noAccount": "Añade primero una cuenta — la sesión del navegador pertenece a una cuenta.",

  // Snapshots
  "snap.title": "Instantáneas",
  "snap.compare": "Comparar",
  "snap.column.source": "Origen",
  "snap.column.label": "Etiqueta",
  "snap.column.captured": "Capturada",
  "snap.column.followers": "Seguidores",
  "snap.column.following": "Seguidos",
  "snap.source.instagram_export": "Exportación de Instagram",
  "snap.source.browser": "Navegador",
  "snap.source.manual": "Manual",
  "snap.pickOlder": "Instantánea antigua",
  "snap.pickNewer": "Instantánea nueva",
  "snap.unchanged": "{count} sin cambios",
  "snap.deleteSnapshot": "Eliminar instantánea",
  "snap.deleteBody":
    "Las instantáneas son la fuente de tus análisis. Eliminar no se puede deshacer.",
  "snap.empty": "Aún no hay instantáneas",
  "snap.emptyBody":
    "Obtén tus listas desde el navegador para crear la primera instantánea.",

  // Movement (ADR 0016)
  "movement.title": "Movimiento de seguidores",
  "movement.headlineBoth":
    "Desde la última revisión ({when}): −{lost} seguidores, +{gained} nuevos",
  "movement.headlineLost": "Desde la última revisión ({when}): −{lost} seguidores",
  "movement.headlineGained":
    "Desde la última revisión ({when}): +{gained} nuevos seguidores",
  "movement.headlineNeutral":
    "Desde la última revisión ({when}): sin cambios en seguidores",
  "movement.noPrevious": "Aún no hay una instantánea anterior",
  "movement.noPreviousBody":
    "El movimiento es la diferencia entre tus dos instantáneas más recientes. Vuelve a obtenerla del navegador para crear una.",
  "movement.olderSnapshot": "Anterior: {source} · {when}",
  "movement.newerSnapshot": "Más reciente: {source} · {when}",
  "movement.newFollowers": "Nuevos seguidores",
  "movement.lostFollowers": "Seguidores perdidos",
  "movement.newFollows": "Seguidos nuevos",
  "movement.unfollows": "Dejados de seguir",
  "movement.viewAll": "Ver todo",
  "movement.bridgeUnfollow": "Dejar de seguir a los {count} que dejaron de seguirte",
  "movement.bridgeRemove":
    "Quitar a los {count} nuevos seguidores que no te siguen de vuelta",
  "movement.trendTitle": "Evolución de seguidores",
  "movement.trend.followers": "Seguidores",
  "movement.trend.following": "Siguiendo",
  "movement.tab.follower": "Seguidores",
  "movement.tab.following": "Siguiendo",
  "movement.kindLabel": "Seguidores o siguiendo",
  "movement.directionLabel": "Ganados o perdidos",
  "movement.emptyGained.follower": "Sin nuevos seguidores desde la última revisión",
  "movement.emptyGained.following": "Sin nuevos seguidos desde la última revisión",
  "movement.emptyLost.follower": "Sin seguidores perdidos desde la última revisión",
  "movement.emptyLost.following": "Sin seguidos perdidos desde la última revisión",
  "movement.empty": "Sin movimiento desde la última revisión",

  // Account tracking (spec `account-tracking`)
  "tracking.title": "Seguimiento de cuentas",
  "tracking.intro":
    "Rastrea cuentas de terceros: escanea sus listas de seguidores y seguidos en tu navegador visible, y observa las cifras y el movimiento a lo largo del tiempo. Solo lectura — el seguimiento nunca cambia nada en Instagram.",
  "tracking.empty": "Aún no hay objetivos rastreados",
  "tracking.emptyBody":
    "Añade un objetivo desde tus propios seguidores o seguidos, o escribe cualquier nombre de usuario — luego escanéalo para capturar sus listas.",
  "tracking.add": "Añadir objetivo",
  "tracking.addTitle": "Añadir un objetivo rastreado",
  "tracking.addHint":
    "Elige a alguien de tus propias listas, o añade cualquier nombre de usuario a mano. El objetivo se escanea en tu navegador visible — solo lectura.",
  "tracking.limitNote":
    "La mayoría de las listas se escanean por completo. Algunas se capturan parcialmente — Instagram no siempre muestra todas las cuentas que cuenta (desactivadas, ocultas o bloqueadas), y las listas muy grandes alcanzan un límite de lectura.",
  "tracking.addManual": "O añade un nombre de usuario a mano",
  "tracking.addManualPlaceholder": "nombre de usuario (sin @)",
  "tracking.addManualAdd": "Añadir",
  "tracking.pickerEmpty": "Ningún perfil coincide — prueba otra búsqueda u otra vista.",
  "tracking.added": "Ahora rastreas a @{username}",
  "tracking.duplicate": "@{username} ya es un objetivo",
  "tracking.addedFrom.own_follower": "Seguidor propio",
  "tracking.addedFrom.own_following": "Seguido propio",
  "tracking.addedFrom.manual": "Manual",
  "tracking.privacy.private": "Privada",
  "tracking.privacy.public": "Pública",
  "tracking.privacy.unknown": "Privacidad desconocida",
  "tracking.neverScanned": "Nunca escaneado",
  "tracking.column.counts": "Últimas cifras",
  "tracking.column.lastScan": "Último escaneo",
  "tracking.scan": "Escanear",
  "tracking.scanning": "Escaneando…",
  "tracking.scanRunning": "Escaneando a @{username} en tu navegador…",
  "tracking.outcome.success": "Éxito",
  "tracking.outcome.partial": "Parcial",
  "tracking.outcome.failed": "Fallido",
  "tracking.reason.private_account": "la cuenta es privada",
  "tracking.reason.rate_limited": "Instagram limitó la velocidad del escaneo",
  "tracking.reason.challenge": "Instagram mostró un desafío de seguridad",
  "tracking.reason.not_found": "no se encontró el perfil",
  "tracking.reason.incomplete": "las listas no se pudieron leer por completo",
  "tracking.scanDone": "Escaneo completo: {followers} seguidores, {following} seguidos.",
  "tracking.scanPartial": "Escaneo parcial — {reason}. Cifras capturadas, listas no evaluables.",
  "tracking.scanPartialLists": "Escaneo parcial — {reason}. Cifras + listas parciales capturadas.",
  "tracking.scanFailed": "Escaneo fallido — {reason}.",
  "tracking.scanUpToDate": "El último escaneo es reciente — no se capturó nada nuevo.",
  "tracking.detail.back": "Todos los objetivos",
  "tracking.detail.latestCounts": "Últimas cifras",
  "tracking.detail.followers": "Seguidores",
  "tracking.detail.following": "Seguidos",
  "tracking.detail.notScannable": "listas no evaluables",
  "tracking.detail.partial": "lista parcial",
  "tracking.detail.noSnapshot": "Aún no hay instantánea — escanea para capturar las cifras.",
  "tracking.detail.history": "Historial de escaneos",
  "tracking.detail.noHistory": "Aún no hay escaneos",
  "tracking.detail.noHistoryBody":
    "Escanea este objetivo para capturar sus listas de seguidores y seguidos.",
  "tracking.detail.delete": "Quitar objetivo",
  "tracking.detail.deleteBody":
    "¿Quitar a @{username} y todas sus instantáneas y su historial de escaneos? Esto no se puede deshacer.",
  "tracking.detail.deleted": "Se quitó a @{username}",
  "tracking.attempt.at": "{outcome} · {when}",
  "tracking.movement.title": "Movimiento",
  "tracking.movement.noPair": "Escanea este objetivo dos veces para ver el movimiento",
  "tracking.movement.noPairBody":
    "El movimiento compara las dos instantáneas más recientes del objetivo.",
  "tracking.movement.newFollowers": "Nuevos seguidores",
  "tracking.movement.lostFollowers": "Seguidores perdidos",
  "tracking.movement.newFollows": "Nuevos seguidos",
  "tracking.movement.unfollows": "Dejados de seguir",
  "tracking.movement.notScannable":
    "El movimiento de miembros no se puede determinar — las listas no se capturaron por completo.",
  "tracking.movement.emptyGained.follower": "Sin nuevos seguidores desde el último escaneo",
  "tracking.movement.emptyLost.follower": "Sin seguidores perdidos desde el último escaneo",
  "tracking.movement.emptyGained.following": "Sin nuevos seguidos desde el último escaneo",
  "tracking.movement.emptyLost.following": "Sin seguidos perdidos desde el último escaneo",
  "tracking.movement.partialCaptureNote":
    "Esta lista se capturó solo parcialmente ({captured} de {total}), así que no se puede determinar de forma fiable qué cuentas son nuevas o se perdieron — consulta los miembros capturados arriba.",
  "tracking.detail.trendTitle": "Tendencia de cifras",
  "tracking.detail.noTrend": "Aún no hay instantáneas — escanea para iniciar la tendencia.",
  "tracking.members.title": "Miembros capturados",
  "tracking.members.noSnapshots":
    "Aún no hay instantáneas — escanea para capturar las listas de miembros.",
  "tracking.members.snapshotLabel": "Instantánea",
  "tracking.members.latest": "más reciente",
  "tracking.members.empty": "Ningún miembro coincide — prueba otra búsqueda.",
  "tracking.members.partialNote":
    "Lista parcial — Instagram limita cuántos miembros se pueden leer, así que solo se muestran las filas que logró leer.",

  // Remote access (spec `remote-access`)
  "nav.remoteAccess": "Acceso remoto",
  "remote.title": "Acceso remoto",
  "remote.intro":
    "Alcanza este panel desde tus propios dispositivos a través de una tailnet privada de Tailscale. La app sigue vinculada a 127.0.0.1 — Tailscale proxyea el endpoint HTTPS de la tailnet hacia ella.",
  "remote.status.on": "El acceso remoto está activo",
  "remote.status.off": "El acceso remoto está desactivado",
  "remote.tailnetUrl": "URL de la tailnet",
  "remote.serving": "Sirviendo",
  "remote.notServing": "No sirviendo",
  "remote.enable": "Activar acceso remoto",
  "remote.disable": "Desactivar acceso remoto",
  "remote.exposureNote":
    "Cualquier dispositivo de tu tailnet puede alcanzar esta URL. Las credenciales de dispositivos emparejados siguen protegiendo la API; las ACL de la tailnet son tu responsabilidad.",
  "remote.checkAgain": "Volver a comprobar",
  "remote.tailscale.not_installed": "No instalado",
  "remote.tailscale.not_running": "No en ejecución",
  "remote.tailscale.needs_login": "Requiere inicio de sesión",
  "remote.tailscale.connected": "Conectado",
  "remote.wizard.notInstalled.title": "Tailscale no encontrado",
  "remote.wizard.notInstalled.body":
    "El acceso remoto necesita Tailscale. Instálalo desde el sitio oficial y vuelve aquí.",
  "remote.wizard.notInstalled.action": "Descargar Tailscale",
  "remote.wizard.notRunning.title": "Tailscale no está en ejecución",
  "remote.wizard.notRunning.body": "Inicia Tailscale en esta máquina y vuelve aquí.",
  "remote.wizard.needsLogin.title": "Inicia sesión en Tailscale",
  "remote.wizard.needsLogin.body":
    "Inicia sesión a través del flujo oficial de Tailscale. Esta app nunca te pide tus credenciales de Tailscale.",
  "remote.wizard.needsLogin.action": "Abrir Tailscale",
  "remote.wizard.connected.title": "Tailscale está conectado",
  "remote.wizard.connected.body":
    "Activa el acceso remoto para exponer el panel a tu tailnet mediante HTTPS.",
  "remote.wizard.magicdns":
    "MagicDNS está desactivado, así que no hay nombre de host de tailnet. Actívalo en la consola de administración de Tailscale para obtener un nombre de host con certificado de confianza.",
  "remote.pair.title": "Emparejar un dispositivo",
  "remote.pair.intro":
    "Escanea este código QR con tu teléfono para emparejarlo. El código es de un solo uso y caduca pronto.",
  "remote.pair.label": "Nombre del dispositivo",
  "remote.pair.labelPlaceholder": "p. ej. iPhone",
  "remote.pair.generate": "Generar código de emparejamiento",
  "remote.pair.scanHint": "Escanea con la cámara de tu teléfono",
  "remote.pair.typedCode": "O escribe este código en tu teléfono",
  "remote.pair.expiresIn": "Caduca en {time}",
  "remote.pair.expired": "Este código ha caducado. Genera uno nuevo.",
  "remote.pair.noHostname":
    "Se necesita un nombre de host de tailnet para construir el enlace de emparejamiento. Activa MagicDNS primero.",
  // Phone-side pairing claim (design D5): the device that scanned the QR.
  "pair.title": "Emparejando este dispositivo…",
  "pair.failedTitle": "Emparejamiento fallido",
  "pair.failedHint":
    "Pide al host que genere un nuevo código de emparejamiento y escanéalo de nuevo.",
  "pair.failedGeneric":
    "No se pudo contactar al host. Revisa tu conexión e inténtalo de nuevo.",
  "remote.devices.title": "Dispositivos emparejados",
  "remote.devices.empty": "Aún no hay dispositivos emparejados.",
  "remote.devices.lastSeen": "Visto por última vez {when}",
  "remote.devices.neverSeen": "Nunca usado",
  "remote.devices.revoked": "Revocado",
  "remote.devices.revoke": "Revocar",
  "remote.devices.revokeConfirm":
    "¿Revocar la credencial de este dispositivo? Ya no podrá alcanzar el panel.",

  // Notificaciones (Web Push del dispositivo emparejado; diseño D6)
  "remote.notifications.title": "Notificaciones en este dispositivo",
  "remote.notifications.intro":
    "Recibe una notificación cuando una operación termine, o cuando Instagram pause una ejecución y necesites reanudarla. Las notificaciones llevan solo conteos — nunca nombres de usuario ni texto de mensajes.",
  "remote.notifications.enable": "Activar notificaciones",
  "remote.notifications.disable": "Desactivar notificaciones",
  "remote.notifications.on": "Las notificaciones están activas en este dispositivo",
  "remote.notifications.off": "Las notificaciones están desactivadas",
  "remote.notifications.denied":
    "Las notificaciones están bloqueadas en los ajustes del sitio de este navegador. Permite las notificaciones para este sitio e inténtalo de nuevo.",
  "remote.notifications.unsupported": "Este navegador no admite notificaciones push.",

  // Settings
  "set.title": "Ajustes",
  "set.appearance": "Apariencia",
  "set.theme": "Tema",
  "set.theme.light": "Claro",
  "set.theme.dark": "Oscuro",
  "set.theme.system": "Del sistema",
  "set.language": "Idioma",
  "set.lang.en": "English",
  "set.lang.es": "Español",
  "set.storyViewing": "Visualización de historias (experimental)",
  "set.storyViewingBody":
    "Ve historias sin activar el acuse de recibo de Instagram, y descarga el contenido multimedia. Evasión experimental de la plataforma — bajo tu propio riesgo. Desactivado de forma predeterminada; cada ejecución aún pide consentimiento explícito.",
  "set.storyViewingEnable": "Activar la visualización de historias",
  "set.storyViewingDisable": "Desactivar la visualización de historias",
  "set.dmReading": "Lectura silenciosa de MD (experimental)",
  "set.dmReadingBody":
    "Lee hilos de Direct sin activar el acuse de «Visto» de Instagram, y ve los mensajes capturados. Evasión experimental de la plataforma — bajo tu propio riesgo. Desactivado de forma predeterminada; cada ejecución aún pide consentimiento explícito.",
  "set.dmReadingEnable": "Activar la lectura de MD",
  "set.dmReadingDisable": "Desactivar la lectura de MD",
  "set.about": "Acerca de",
  "set.version": "Versión",
  "set.schema": "Esquema de base de datos",
  "set.localNote":
    "Todo se ejecuta y almacena en esta máquina. Ningún dato de cuenta se envía a ningún sitio, y nunca se introducen credenciales de Instagram en esta aplicación.",

  // AI assistant (ADR 0029; spec `ai-chat`)
  "assistant.title": "Asistente",
  "assistant.open": "Abrir el asistente",
  "assistant.provider": "Proveedor",
  "assistant.newChat": "Chat nuevo",
  "assistant.placeholder": "Pregunta sobre tus seguidores…",
  "assistant.send": "Enviar",
  "assistant.empty":
    "Haz una pregunta sobre tus datos. El asistente responde a partir de tus analíticas locales y puede consultar información con las herramientas que hayas habilitado en Ajustes.",
  "assistant.noProviders": "Ningún proveedor de LLM configurado",
  "assistant.noProvidersBody":
    "Añade un proveedor (compatible con OpenAI, Anthropic o Gemini) en Ajustes para empezar a chatear. Tu clave de API permanece en esta máquina.",
  "assistant.goToSettings": "Abrir Ajustes",
  "assistant.typing": "El asistente está respondiendo…",
  "assistant.history": "Chats",
  "assistant.historyEmpty": "Aún no hay conversaciones",
  "assistant.deleteConversation": "Eliminar conversación",

  // Watchtower change digest (spec `watchtower`)
  "watchtower.title": "Qué cambió",
  "watchtower.followersSummary": "Seguidores: +{gained} nuevos, −{lost} perdidos",
  "watchtower.followingSummary": "Siguiendo: +{gained} nuevos, −{lost} perdidos",
  "watchtower.snapshotPair": "Comparando {older} → {newer}",
  "watchtower.noChanges": "Sin cambios desde la última instantánea.",
  "watchtower.unfollowAction": "Dejar de seguir a estos {count}",
  "watchtower.removeAction": "Eliminar a estos {count} seguidores",
  "watchtower.draftCreated":
    "Borrador creado — revísalo y confírmalo en la pantalla de Operaciones para ejecutarlo. Aún no se ha cambiado nada.",

  // AI assistant — provider configuration (spec `ai-providers`)
  "set.llmProviders": "Proveedores de LLM",
  "set.llmProvidersBody":
    "Los endpoints con los que puede hablar el asistente. La clave de API se almacena en esta máquina (nunca en la base de datos) y solo se envía al proveedor que configures.",
  "set.llmProviderAdd": "Añadir proveedor",
  "set.llmProviderAddTitle": "Añadir proveedor",
  "set.llmProviderEditTitle": "Editar proveedor",
  "set.llmProviderName": "Nombre",
  "set.llmProviderBaseUrl": "URL base",
  "set.llmProviderBaseUrlHint": "El endpoint de API del proveedor (p. ej. http://localhost:11434 para Ollama).",
  "set.llmProviderProtocol": "Protocolo",
  "set.llmProviderModel": "Modelo",
  "set.llmProviderApiKey": "Clave de API",
  "set.llmProviderApiKeyHint": "Opcional. Se almacena en esta máquina; la API nunca la devuelve.",
  "set.llmProviderApiKeyKeepHint": "Déjalo en blanco para mantener la clave almacenada sin cambios.",
  "set.llmProviderKeySet": "Clave configurada",
  "set.llmProviderNoKey": "Sin clave",
  "set.llmProviderCheck": "Comprobar conexión",
  "set.llmProviderChecking": "Comprobando…",
  "set.llmProviderCheckOk": "Conexión correcta",
  "set.llmProviderCheckFailed": "Conexión fallida",
  "set.llmProvidersEmpty": "Ningún proveedor configurado",
  "set.llmProvidersEmptyBody":
    "Añade un endpoint compatible con OpenAI, Anthropic o Gemini para empezar a usar el asistente.",
  "set.llmProviderDeleteTitle": "¿Eliminar proveedor?",
  "set.llmProviderDeleteBody":
    "Se eliminan el proveedor y su clave de API almacenada. Las conversaciones conservan su historial pero pierden su proveedor.",
  "set.llmProviderDeleted": "Proveedor eliminado",
  "set.llmProtocol.openai-compatible": "Compatible con OpenAI",
  "set.llmProtocol.anthropic": "Anthropic",
  "set.llmProtocol.gemini": "Gemini",

  // AI assistant — permission editor (spec `ai-permissions`)
  "set.llmPermissions": "Permisos del asistente",
  "set.llmPermissionsBody":
    "Lo que el asistente puede ver y hacer. El servidor lo aplica en el punto de acceso a datos y ejecución de herramientas: un alcance denegado se rechaza independientemente de la interfaz.",
  "set.llmPermissionsNote":
    "Los preajustes rellenan todos los interruptores; después puedes ajustar alcances individuales. Las lecturas sensibles y las propuestas de cambios en Instagram están desactivadas de forma predeterminada.",
  "set.preset.readOnly": "Solo lectura",
  "set.preset.readAndScans": "Lectura + escaneos",
  "set.preset.full": "Acceso completo",
  "set.scopeGroup.read": "Leer datos",
  "set.scopeGroup.sensitive": "Lecturas sensibles",
  "set.scopeGroup.actions": "Acciones",
  "set.scope.read.analytics": "Resúmenes de analíticas",
  "set.scope.read.relationships": "Listas de relaciones",
  "set.scope.read.profiles": "Búsqueda de perfiles",
  "set.scope.read.snapshots": "Deltas de instantáneas",
  "set.scope.read.operations": "Operaciones",
  "set.scope.read.privacy": "Listas de privacidad",
  "set.scope.read.tracking": "Objetos rastreados",
  "set.scope.read.dms": "Mensajes directos",
  "set.scope.read.story_media": "Contenido de historias",
  "set.scope.action.scans": "Escaneos",
  "set.scope.action.browser_session": "Abrir sesión del navegador",
  "set.scope.action.local_deletes": "Eliminaciones locales",
  "set.scope.action.instagram_changes": "Propuestas de cambios en Instagram",

  // AI assistant — per-provider permission overrides (spec `ai-permissions`)
  "set.providerPermissions": "Permisos",
  "set.providerPermissionsTitle": "Permisos para {name}",
  "set.providerPermissionsBody":
    "Lo que {name} ({model}) puede ver y hacer. Esta configuración anula la línea base global solo para este proveedor: activar un alcance establece una anulación aquí; ↺ la borra y vuelve a la configuración global.",
  "set.providerPermissionsPresets": "Establecer todo a la vez",
  "set.providerPermissionsOverride": "anulación",
  "set.providerPermissionsClear": "Borrar anulación (volver a la configuración global)",
  "set.providerPermissionsNote":
    "Precedencia: las anulaciones de este proveedor tienen prioridad sobre las configuraciones de superficie y globales. El servidor lo aplica: un alcance denegado se rechaza independientemente de la interfaz.",

  // AI assistant — server-side controls (design D8, task 8.3)
  "set.llmAssistant": "Asistente",
  "set.llmAssistantBody":
    "Desactiva el asistente para ocultarlo y rechazar las solicitudes de chat (el servidor lo aplica). Borrar el historial elimina todas las conversaciones almacenadas.",
  "set.llmAssistantEnable": "Activar asistente",
  "set.llmAssistantDisable": "Desactivar asistente",
  "set.llmHistoryClear": "Borrar historial de conversaciones",
  "set.llmHistoryClearTitle": "¿Borrar el historial de conversaciones?",
  "set.llmHistoryClearBody":
    "Se eliminan todas las conversaciones almacenadas y sus mensajes. Esta acción no se puede deshacer.",
  "set.llmHistoryCleared": "Se borraron {count} conversación(es)",
};
