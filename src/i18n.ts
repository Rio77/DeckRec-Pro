import { useEffect, useState } from "react";

export function isSpanishLocale(raw?: string | null): boolean {
  if (!raw || typeof raw !== "string") return false;
  const norm = raw.trim().toLowerCase();
  if (!norm) return false;
  return (
    norm === "spanish" ||
    norm === "latam" ||
    norm === "es" ||
    norm.startsWith("es-") ||
    norm.startsWith("es_")
  );
}

function detectSpanishSync(): boolean {
  try {
    const win = window as unknown as {
      LocalizationManager?: { m_rgLocalesToUse?: string[] };
    };
    const steamLocale = win?.LocalizationManager?.m_rgLocalesToUse?.[0];
    if (steamLocale) return isSpanishLocale(steamLocale);
  } catch {
    // ignore
  }
  try {
    const docLang = document?.documentElement?.lang;
    if (docLang) return isSpanishLocale(docLang);
  } catch {
    // ignore
  }
  try {
    if (typeof navigator !== "undefined") {
      const primary = navigator.languages?.[0] || navigator.language;
      if (primary) return isSpanishLocale(primary);
    }
  } catch {
    // ignore
  }
  return false;
}

let currentEs = detectSpanishSync();

function buildStrings(isEs: boolean) {
  return {
    title: "DeckRec Pro",
    loadingPlugin: isEs ? "Cargando DeckRec Pro…" : "Loading DeckRec Pro…",
    tabExport: isEs ? "Exportar" : "Export",
    tabRecord: isEs ? "Grabación" : "Record",
    tabLibrary: isEs ? "Biblioteca" : "Library",
    sectionControl: isEs ? "Control de Grabación" : "Recording Control",
    readyBadge: isEs ? "LISTO" : "READY",
    startRec: isEs ? "Iniciar Grabación" : "Start Recording",
    stopRec: isEs ? "Detener Grabación" : "Stop Recording",
    startReplay: isEs ? "Iniciar Buffer Replay" : "Start Replay Buffer",
    stopReplay: isEs ? "Detener Buffer Replay" : "Stop Replay Buffer",
    saveReplayNow: isEs ? "Guardar últimos" : "Save Last",
    replayBadge: isEs ? "REPLAY ACTIVO" : "REPLAY BUFFER",
    finalizing: isEs ? "Finalizando archivo…" : "Finalizing file…",
    recordingBadge: isEs ? "GRABANDO" : "RECORDING",
    droppedWarn: isEs ? "cuadros perdidos" : "dropped frames",
    freeSpaceLabel: isEs ? "libres" : "free",
    recoverableBanner: isEs ? "Grabación interrumpida detectada" : "Interrupted recording found",
    recoverBtn: isEs ? "Recuperar" : "Recover",
    discardBtn: isEs ? "Descartar" : "Discard",
    toastRecovered: isEs ? "Grabación recuperada" : "Recording recovered",
    toastAutoStopLowDisk: isEs
      ? "Grabación detenida automáticamente por poco espacio libre (< 512 MB)."
      : "Recording auto-stopped due to low free disk space (< 512 MB).",
    toastAutoStopMaxDur: isEs
      ? "Grabación detenida al alcanzar la duración máxima configurada."
      : "Recording auto-stopped at configured maximum duration.",
    bindBackBtnTitle: isEs ? "Botón trasero rápido" : "Quick Back Grip",
    bindBackBtnSub: isEs ? "Pulsa para asignar al juego actual" : "Press to bind for the running game",
    bindBackBtnNoGame: isEs
      ? "Inicia un juego para asignar o anular L4, L5, R4 o R5 en ese juego."
      : "Launch a game to assign or override L4, L5, R4 or R5 for that game.",
    bindBackBtnDefaultNoGame: isEs
      ? "Por defecto global activo · Inicia un juego para cambiarlo solo ahí."
      : "Global default active · Launch a game to override for that title.",
    bindBackBtnDefaultTag: isEs ? "Por defecto" : "Default",
    bindBackBtnGameTag: isEs ? "Juego" : "Game",
    bindBackBtnDisabledTag: isEs ? "Desactivado" : "Disabled",
    bindBackBtnClear: isEs ? "Pulsa de nuevo para quitar" : "Press again to unbind",
    bindBackBtnUsingDefault: isEs
      ? "Usando botón por defecto · Pulsa el marcado para desactivarlo en este juego"
      : "Using default grip · Press active grip to disable for this game",
    bindBackBtnDisabledHint: isEs
      ? "Botón por defecto desactivado en este juego · Pulsa otro para asignar"
      : "Default grip disabled for this game · Press any grip to assign",
    bindBackBtnRestoreDefault: isEs ? "Restaurar por defecto" : "Restore default",
    bindBackBtnSaved: isEs ? "Atajo asignado a" : "Shortcut bound to",
    bindBackBtnCleared: isEs ? "Atajo restaurado al valor por defecto" : "Shortcut restored to default",
    bindBackBtnDisabledToast: isEs ? "Atajo desactivado para este juego" : "Shortcut disabled for this game",
    defaultBackBtn: isEs ? "Botón trasero por defecto" : "Default Back Grip",
    defaultBackBtnNone: isEs ? "Sin botón por defecto" : "None (per-game only)",
    sectionSettings: isEs ? "Captura Rápida" : "Quick Capture",
    settingsAudioTitle: isEs ? "Audio y Micrófono" : "Audio & Microphone",
    settingsAdvancedTitle: isEs ? "Pantalla y Avanzado" : "Display & Advanced",
    summarySystemOnly: isEs ? "Solo sistema" : "System only",
    summaryMicOnly: isEs ? "Solo mic" : "Mic only",
    summaryAudioOff: isEs ? "Sin audio" : "Muted",
    summarySystemMic: isEs ? "Sistema + Mic" : "System + Mic",
    summaryAutoRot: isEs ? "Auto-rot" : "Auto-rot",
    summaryManualRot: isEs ? "Rot" : "Rot",
    resolution: isEs ? "Resolución de salida" : "Output Resolution",
    resOptions: {
      native: isEs ? "Actual (1280x800)" : "Current (1280x800)",
      "1080p_fit": isEs ? "1080p Sin Recorte (aspecto fiel)" : "1080p Fit (preserve aspect)",
      "1080p_crop": isEs ? "1080p Recorte 16:9 (800p→1080p lleno)" : "1080p Crop 16:9 (full frame)",
      "1080p_stretch": isEs ? "1080p Estirar (llenar 16:9)" : "1080p Stretch (fill 16:9)",
      "1200p": "1200p (1920x1200 — 16:10)",
    },
    fps: isEs ? "Cuadros por segundo" : "Frame Rate",
    profile: isEs ? "Perfil de calidad" : "Quality Profile",
    profileShort: {
      balanced_mp4: "MP4 QP21",
      high_quality_mp4: "MP4 Ultra",
      master_ultra: "MKV Master",
    },
    profileOptions: {
      balanced_mp4: isEs ? "MP4 Alta Calidad (H.264 QP21 + AAC)" : "MP4 High Quality (H.264 QP21 + AAC)",
      high_quality_mp4: isEs ? "MP4 Ultra (H.264 QP17 + AAC 320k)" : "MP4 Ultra (H.264 QP17 + AAC 320k)",
      master_ultra: isEs ? "Master Máxima Calidad (MKV QP13 + FLAC)" : "Master Ultra (MKV QP13 + FLAC)",
    },
    overlays: isEs ? "Incluir superposiciones de Steam" : "Include Steam Overlays",
    captureNotice: (msg: string) => isEs ? ({
      "Display disconnected.": "Se desconectó la pantalla. Se detuvo la captura.",
      "Capture interrupted.": "Se interrumpió la captura.",
      "No usable display image. Check the active screen.": "No se pudo capturar la imagen. Revisá la pantalla activa.",
    } as Record<string, string>)[msg] ?? msg : msg,
    overlaysDesc: isEs ? "Graba estadísticas (FPS, RAM, etc.) y avisos cuando Steam los muestra en capas separadas." : "Record stats (FPS, RAM, etc.) and notifications when Steam displays them on separate layers.",
    audioSystem: isEs ? "Grabar audio del sistema" : "Record System Audio",
    audioMic: isEs ? "Mezclar micrófono" : "Mix Microphone",
    micGain: isEs ? "Ganancia de micrófono" : "Microphone Gain",
    separateTracks: isEs ? "Pistas de audio separadas" : "Separate Audio Tracks",
    separateTracksDesc: isEs
      ? "Guarda juego y micrófono en pistas independientes"
      : "Saves game audio and microphone on separate tracks",
    cursor: isEs ? "Mostrar cursor" : "Show Cursor",
    includeGameName: isEs ? "Incluir nombre del juego en el archivo" : "Include Game Name in Filename",
    sidebarShortcut: isEs ? "Acceso Rápido" : "Quick Access",
    sidebarShortcutDesc: isEs
      ? "Añade DeckRec Pro directo a la barra ··· (sin entrar a Decky)"
      : "Pin DeckRec Pro directly in Steam's ··· sidebar (bypass Decky)",
    toastSidebarAdded: isEs
      ? "Acceso Rápido activado · Vuelve a abrir ··· si no aparece al instante"
      : "Quick Access enabled · Reopen ··· if it does not appear immediately",
    toastSidebarRemoved: isEs ? "Acceso Rápido desactivado" : "Quick Access disabled",
    toastSidebarUnavailable: isEs
      ? "No se pudo activar Acceso Rápido en esta versión de Decky"
      : "Could not enable Quick Access on this Decky version",
    startDelay: isEs ? "Retardo al iniciar" : "Start Delay",
    startDelayImmediate: isEs ? "Inmediato (0 s)" : "Immediate (0 s)",
    maxDuration: isEs ? "Duración máxima automática" : "Auto-Stop Max Duration",
    maxDurationNone: isEs ? "Sin límite" : "Unlimited",
    replayMode: isEs ? "Modo Instant Replay" : "Instant Replay Buffer",
    replayOff: isEs ? "Desactivado (grabación normal)" : "Off (standard recording)",
    replayPowerNote: isEs
      ? "Solo consume batería/recursos cuando inicias el buffer activamente."
      : "Only uses battery/resources while the replay buffer is actively started.",
    bookmarkNowBtn: isEs ? "Marcar momento" : "Bookmark Moment",
    toastBookmarkAdded: isEs ? "Momento marcado" : "Moment bookmarked",
    autoRotation: isEs ? "Detección automática de orientación" : "Auto-detect Screen Orientation",
    autoRotationDesc: isEs
      ? "Detecta la rotación real de la pantalla interna o externa"
      : "Automatically matches internal or external display orientation",
    manualRotation: isEs ? "Orientación manual" : "Manual Orientation",
    manualRotationOptions: {
      "0": isEs ? "0° (Horizontal estándar)" : "0° (Standard landscape)",
      "90": isEs ? "90° (Rotar horario)" : "90° (Clockwise)",
      "180": isEs ? "180° (Invertida)" : "180° (Inverted)",
      "270": isEs ? "270° (Steam Deck LCD)" : "270° (Steam Deck LCD)",
    },
    storage: isEs ? "Carpeta de destino" : "Output Folder",
    sectionRecordings: isEs ? "Biblioteca" : "Library",
    viewVideos: "Videos",
    viewImages: isEs ? "Imágenes" : "Images",
    imagesBtn: isEs ? "Imágenes" : "Images",
    allImagesBtn: isEs ? "Todas" : "All",
    clipImagesBtn: isEs ? "Este video" : "This clip",
    backToVideos: isEs ? "Videos" : "Videos",
    noImages: isEs ? "Todavía no hay capturas guardadas." : "No snapshots saved yet.",
    noImagesForVideo: isEs ? "Este video no tiene capturas PNG." : "No PNG snapshots for this video.",
    viewPhotoBtn: isEs ? "Ver imagen" : "View Image",
    confirmDelPhotoTitle: isEs ? "Eliminar captura" : "Delete Snapshot",
    confirmDelPhotoDesc: isEs ? "¿Seguro que quieres eliminar esta imagen de forma permanente?" : "Permanently delete this snapshot image?",
    confirmBatchDelPhotoTitle: isEs ? "Eliminar capturas seleccionadas" : "Delete Selected Snapshots",
    confirmBatchDelPhotoDesc: isEs
      ? "¿Seguro que quieres eliminar permanentemente las imágenes seleccionadas?"
      : "Permanently delete the selected snapshot images?",
    photoZoomHint: isEs ? "Zoom" : "Zoom",
    photoNavHint: isEs ? "Anterior / Siguiente" : "Prev / Next",
    photoHideHudHint: isEs ? "Ocultar HUD" : "Hide HUD",
    photoDeleteHint: isEs ? "Eliminar" : "Delete",
    photoCloseHint: isEs ? "Cerrar" : "Close",
    photoDeletedToast: isEs ? "Captura eliminada" : "Snapshot deleted",
    sectionCompression: isEs ? "Ajustes de Compresión" : "Compression Settings",
    compPreset: isEs ? "Formato al comprimir" : "Compression Preset",
    compThreads: isEs ? "Uso de CPU al comprimir" : "Compression CPU Usage",
    compThreadOptions: {
      "4": isEs ? "Silencioso / Equilibrado (4 hilos)" : "Quiet / Balanced (4 threads)",
      "2": isEs ? "Mínimo en segundo plano (2 hilos)" : "Background Minimal (2 threads)",
      "0": isEs ? "Máxima velocidad (todos los núcleos)" : "Max Speed (all cores)",
    },
    compOptions: {
      hevc_visual_lossless: isEs ? "H.265 10-bit Sin pérdida visual (CRF 18)" : "H.265 10-bit Visually Lossless (CRF 18)",
      hevc_compact: isEs ? "H.265 Compacto (CRF 21)" : "H.265 Compact (CRF 21)",
      h264_compat: isEs ? "H.264 Universal (CRF 18)" : "H.264 Universal (CRF 18)",
      share_discord_10mb: isEs ? "Compartir Discord Gratis (< 10 MB)" : "Share Discord Free (< 10 MB)",
      share_discord_25mb: isEs ? "Compartir Discord / WhatsApp (< 25 MB)" : "Share Discord / WhatsApp (< 25 MB)",
      share_telegram_50mb: isEs ? "Compartir Telegram (< 50 MB)" : "Share Telegram (< 50 MB)",
    },
    compShort: {
      hevc_visual_lossless: "H.265 CRF 18",
      hevc_compact: "H.265 CRF 21",
      h264_compat: "H.264 CRF 18",
      share_discord_10mb: "< 10 MB",
      share_discord_25mb: "< 25 MB",
      share_telegram_50mb: "< 50 MB",
    },
    shareCompress25Btn: isEs ? "Compartir 25MB" : "Share 25MB",
    noneShort: isEs ? "Ninguno" : "None",
    gameGroupAll: isEs ? "Todos" : "All",
    gameGroupGeneral: isEs ? "General" : "General",
    gameFilterHeading: isEs ? "Juego" : "Game",
    animatedPreview: isEs ? "Vista previa animada" : "Animated Preview",
    animatedPreviewDesc: isEs
      ? "Cicla fotogramas al enfocar · Desactívalo para ahorrar batería"
      : "Cycles frames on focus · Turn off to save battery",
    replaceOrig: isEs ? "Reemplazar archivo original" : "Replace Original File",
    replaceOrigDesc: isEs ? "Borra el original tras verificar el comprimido" : "Removes original after verifying compressed file",
    keepOriginalShort: isEs ? "Conserva orig." : "Keeps orig.",
    replaceOriginalShort: isEs ? "Reemplaza orig." : "Replaces orig.",
    compressing: isEs ? "Comprimiendo" : "Compressing",
    queuedBadge: isEs ? "En cola" : "Queued",
    cancelComp: isEs ? "Cancelar compresión" : "Cancel Compression",
    compressBtn: isEs ? "Comprimir" : "Compress",
    compressSelected: isEs ? "Comprimir" : "Compress",
    compressedBadge: isEs ? "Comprimido" : "Compressed",
    filtersBtn: isEs ? "Filtros" : "Filters",
    filterAll: isEs ? "Todos" : "All",
    filterGame: isEs ? "Juego" : "Game",
    filterUncompressed: isEs ? "Sin compr." : "Raw",
    filterCompressed: isEs ? "Comprim." : "Comp.",
    sortRecent: isEs ? "Recientes" : "Newest",
    sortSize: isEs ? "Tamaño" : "Largest",
    sortDuration: isEs ? "Duración" : "Longest",
    deleteBtn: isEs ? "Eliminar" : "Delete",
    refreshBtn: isEs ? "Actualizar" : "Refresh",
    selectModeBtn: isEs ? "Seleccionar" : "Select",
    selectAll: isEs ? "Todos" : "All",
    deselectAll: isEs ? "Ninguno" : "None",
    exitSelectMode: isEs ? "Salir" : "Done",
    selectBtn: isEs ? "Seleccionar" : "Select",
    deselectBtn: isEs ? "Deseleccionar" : "Deselect",
    openMenuHint: isEs ? "Opciones" : "Options",
    selectedCount: isEs ? "seleccionados" : "selected",
    deleteSelected: isEs ? "Eliminar" : "Delete",
    exportBtn: isEs ? "Exportar" : "Export",
    exportSelected: isEs ? "Exportar" : "Export",
    playBtn: isEs ? "Reproducir" : "Play",
    playerRewind: isEs ? "Retroceder 10 segundos" : "Rewind 10 seconds",
    playerForward: isEs ? "Avanzar 10 segundos" : "Forward 10 seconds",
    playerPause: isEs ? "Pausa" : "Pause",
    playerTrimMode: isEs ? "Recortar" : "Trim",
    playerMarkIn: isEs ? "Inicio [" : "Start [",
    playerMarkOut: isEs ? "Fin ]" : "End ]",
    playerTrimDuration: isEs ? "Clip" : "Clip",
    playerSaveClip: isEs ? "Guardar copia" : "Save Copy",
    playerTrimReplace: isEs ? "Reemplazar" : "Replace",
    playerTrimConfirmTitle: isEs ? "¿Reemplazar el video original?" : "Replace original video?",
    playerTrimConfirmBody: isEs
      ? "Se conservará solo el tramo seleccionado y se eliminará el archivo completo."
      : "Only the selected segment will be kept and the full recording will be deleted.",
    playerTrimConfirmYes: isEs ? "Sí, reemplazar" : "Yes, replace",
    playerClearMarks: isEs ? "Limpiar" : "Clear",
    playerSnapshot: isEs ? "PNG" : "PNG",
    playerAddMarker: isEs ? "Marcar ★" : "Mark ★",
    playerRemoveMarker: isEs ? "Quitar ★" : "Unmark ★",
    playerPrevMarker: isEs ? "Ant ★" : "Prev ★",
    playerNextMarker: isEs ? "Sig ★" : "Next ★",
    playerTrimAroundMarker: isEs ? "±15s ★" : "±15s ★",
    trimPreviewStart: isEs ? "Inicio [" : "Start [",
    trimPreviewEnd: isEs ? "Fin ]" : "End ]",
    markersBadge: isEs ? "marcadores" : "markers",
    playerTrimming: isEs ? "Guardando recorte sin pérdida…" : "Saving lossless trim…",
    toastTrimSaved: isEs ? "Recorte guardado" : "Clip trimmed",
    toastSnapshotSaved: isEs ? "Captura PNG guardada" : "PNG snapshot saved",
    renameBtn: isEs ? "Cambiar nombre" : "Rename",
    renameTitle: isEs ? "Cambiar nombre" : "Rename File",
    renameLabel: isEs ? "Nuevo nombre (se conserva la extensión)" : "New name (extension preserved)",
    renamePlaceholder: isEs ? "Nombre del archivo" : "File name",
    renameConfirm: isEs ? "Guardar" : "Save",
    renameCancel: isEs ? "Cancelar" : "Cancel",
    renameEmptyErr: isEs ? "El nombre no puede estar vacío ni contener / \\ .." : "Name cannot be empty or contain / \\ ..",
    playerLoading: isEs ? "Cargando reproductor…" : "Loading player…",
    playerCompatMode: isEs ? "Modo compatibilidad" : "Compatibility mode",
    playerError: isEs ? "No se pudo reproducir este archivo." : "Failed to play this video.",
    playerClose: isEs ? "Cerrar" : "Close",
    playerHudExitTrim: isEs ? "Salir de recorte" : "Exit Trim",
    playerMute: isEs ? "Silenciar" : "Mute",
    playerUnmute: isEs ? "Activar audio" : "Unmute",
    playerHudPlayPause: isEs ? "Reproducir/Pausa" : "Play/Pause",
    playerHudScrub: "±1s",
    toastStarting: isEs ? "La grabación comenzará en un instante…" : "Recording will start shortly…",
    toastSaved: isEs ? "Grabación guardada" : "Recording saved",
    playerHudSeek10: "±10s",
    playerHudSeek30: "±30s",
    playerHudMute: isEs ? "Silenciar" : "Mute",
    playerHudSpeed: isEs ? "Velocidad" : "Speed",
    playerHudBookmark: isEs ? "Marcar ★" : "Bookmark ★",
    playerHudFullscreen: isEs ? "Pantalla completa" : "Fullscreen",
    playerOsdMuted: isEs ? "Silenciado" : "Muted",
    playerOsdUnmuted: isEs ? "Audio activo" : "Unmuted",
    playerOsdPaused: isEs ? "Pausa" : "Paused",
    playerOsdPlaying: isEs ? "Reproduciendo" : "Playing",
    manualTitle: isEs ? "Guía y Atajos" : "Guide & Shortcuts",
    manualClose: isEs ? "Cerrar" : "Close",
    manualTabShortcuts: isEs ? "Atajos" : "Shortcuts",
    manualTabPlayer: isEs ? "Reproductor" : "Player",
    manualTabCompression: isEs ? "Compresión" : "Compression",
    manualShortcutsHeading: isEs ? "Atajos de botones" : "Button Shortcuts",
    manualTabsDesc: isEs ? "Cambiar entre Grabación, Biblioteca y Exportar" : "Switch between Recording, Library and Export",
    manualPlayDesc: isEs ? "Reproducir video / ver imagen (o seleccionar en modo selección)" : "Play video / view image (or toggle select in selection mode)",
    manualMenuDesc: isEs ? "Abrir menú de opciones del elemento" : "Open item options menu",
    manualSelectDesc: isEs ? "Seleccionar / deseleccionar elemento en Biblioteca y Exportar" : "Select / deselect item in Library and Export",
    manualRenameDesc: isEs ? "Cambiar nombre en Biblioteca / Marcar ★ en Reproductor" : "Rename in Library / Bookmark ★ in Player",
    manualBackVideoDesc: isEs ? "Salir del visor o del modo recorte" : "Exit viewer or trim mode",
    manualBackGripsDesc: isEs ? "Iniciar/detener grabación (o guardar Replay si está activo)" : "Start/stop recording (or save Replay if active)",
    manualKeyboardDesc: isEs ? "Atajo global de teclado (siempre activo)" : "Global keyboard shortcut (always active)",
    manualPlayerHeading: isEs ? "Controles en Reproductor, Recorte y Fotos" : "Player, Trim & Photo Viewer Controls",
    manualPlayerTimelineDesc: isEs
      ? "◀▶ ±1s (mantener acelera) • A pausar/reanudar • ↑ pantalla completa limpia • ↓ bajar a controles"
      : "◀▶ ±1s (hold accelerates) • A play/pause • ↑ clean fullscreen • ↓ focus controls",
    manualPlayerShortcutsDesc: isEs
      ? "L1/R1 ±10s • L2/R2 ±30s • X silenciar • Y marcar/quitar ★ • B salir de recorte / volver"
      : "L1/R1 ±10s • L2/R2 ±30s • X mute • Y bookmark ★ • B exit trim / return",
    manualPlayerTrimDesc: isEs
      ? "En pausa puedes avanzar fotograma a fotograma (-1f / +1f) o capturar un fotograma PNG con el botón de imagen. En «Recortar» guarda un clip sin pérdida o exporta un GIF animado (≤ 15 s) hacia Imágenes."
      : "While paused, step frame-by-frame (-1f / +1f) or take a PNG snapshot with the image button. In «Trim», save a lossless clip or export an animated GIF (≤ 15 s) into Images.",
    manualCompressHeading: isEs ? "Compresión, Unión y Miniaturas" : "Compression, Merging & Covers",
    manualCompressBody: isEs
      ? "Comprime por lotes (H.265 CRF 18/21 o H.264), une 2+ clips compatibles sin recodificar con el atajo X, asigna cualquier imagen como miniatura desde Imágenes o libera espacio por juego al final de Biblioteca."
      : "Batch compress (H.265 CRF 18/21 or H.264), losslessly merge 2+ matching clips using X selection, assign any snapshot as a video thumbnail from Images, or compress per-game at the bottom of Library.",
    noRecordings: isEs ? "Todavía no hay grabaciones en esta carpeta." : "No recordings found yet.",
    noMatchingFilter: isEs ? "Ninguna grabación coincide con el filtro actual." : "No recordings match the current filter.",
    confirmDelTitle: isEs ? "Eliminar grabación" : "Delete Recording",
    confirmDelDesc: isEs ? "¿Seguro que quieres eliminar este archivo de forma permanente?" : "Permanently delete this recording file?",
    confirmBatchDelTitle: isEs ? "Eliminar grabaciones seleccionadas" : "Delete Selected Recordings",
    confirmBatchDelDesc: isEs
      ? "¿Seguro que quieres eliminar permanentemente los videos seleccionados?"
      : "Permanently delete the selected recording files?",
    toastRenamed: isEs ? "Nombre actualizado" : "Renamed",
    toastDeletedCount: isEs ? "Eliminados" : "Deleted",
    toastCompDone: isEs ? "Compresión completada" : "Compression complete",
    savedLabel: isEs ? "Ahorrado" : "Saved",

    setAsThumbBtn: isEs ? "Usar como miniatura..." : "Set as Thumbnail...",
    restoreAutoThumbBtn: isEs ? "Restaurar miniatura automática" : "Restore Auto Thumbnail",
    pickVideoForThumbTitle: isEs ? "Elegir video para miniatura" : "Choose Video for Thumbnail",
    pickVideoForThumbEmpty: isEs ? "No hay videos disponibles en la biblioteca." : "No videos available in Library.",
    sourceVideoBadge: isEs ? "Video original" : "Source video",
    toastThumbUpdated: isEs ? "Miniatura actualizada" : "Thumbnail updated",
    toastThumbRestored: isEs ? "Miniatura automática restaurada" : "Auto thumbnail restored",
    playerSetCover: isEs ? "Portada" : "Cover",
    playerPrevFrame: isEs ? "Fotograma anterior (-1f)" : "Previous frame (-1f)",
    playerNextFrame: isEs ? "Fotograma siguiente (+1f)" : "Next frame (+1f)",
    playerExportGif: "GIF",
    playerExportingGif: isEs ? "Generando GIF animado…" : "Generating animated GIF…",
    toastGifSaved: isEs ? "GIF animado guardado en Imágenes" : "Animated GIF saved to Images",
    gifTooLongErr: isEs ? "El GIF animado admite como máximo 15 segundos." : "Animated GIF is limited to 15 seconds max.",
    mergeSelectedBtn: isEs ? "Unir" : "Merge",
    mergingClips: isEs ? "Uniendo clips sin recodificar…" : "Merging clips losslessly…",
    toastMergeSaved: isEs ? "Clips unidos en un video" : "Clips merged",
    mergeNeedTwoErr: isEs ? "Selecciona al menos 2 videos para unir." : "Select at least 2 videos to merge.",
    mergeIncompatibleErr: isEs
      ? "Los videos seleccionados deben tener la misma resolución y códec."
      : "Selected videos must share the same resolution and codec.",
    storageByGameTitle: isEs ? "Espacio por juego" : "Storage by Game",
    storageSavingsEst: isEs ? "ahorro est." : "est. savings",
    compressGameBtn: isEs ? "Comprimir" : "Compress",
    allCompressedBadge: isEs ? "Optimizado" : "Optimized",
    noGamesStorage: isEs ? "No hay grabaciones para analizar." : "No recordings to analyze.",
    frameStepCompatWarn: isEs ? "Paso de fotograma solo en modo directo" : "Frame step requires direct playback",

    exportSectionMethod: isEs ? "Enviar o Copiar" : "Share or Copy",
    exportSelectionSummary: isEs ? "Selección lista" : "Ready to send",
    exportSelectClipsFirst: isEs ? "Marca al menos un archivo abajo" : "Select at least one file below",
    exportWifiBtn: isEs ? "Wi-Fi / LAN" : "Wi-Fi / LAN",
    exportWifiSub: isEs ? "Móvil o PC por QR" : "Phone or PC via QR",
    exportUsbBtn: isEs ? "USB / microSD" : "USB / microSD",
    exportUsbSub: isEs ? "Copia verificada" : "Verified copy",
    exportWifiHint: isEs
      ? "Usa una red privada (Wi-Fi o Dock Ethernet). Transferencia HTTP sin cifrar."
      : "Use a trusted network (Wi-Fi or Dock Ethernet). Transfers use unencrypted HTTP.",
    exportDestHeading: isEs ? "Destino externo (/DeckRec)" : "External Drive (/DeckRec)",
    exportNoDrives: isEs ? "No hay unidades externas disponibles." : "No external drives available.",
    exportChooseDrive: isEs ? "Seleccionar unidad" : "Choose drive",
    exportUnmounted: isEs ? "Sin montar" : "Unmounted",
    exportWorking: isEs ? "Procesando…" : "Working…",
    exportMount: isEs ? "Montar" : "Mount",
    exportUnmount: isEs ? "Desmontar de forma segura" : "Safely unmount",
    exportDriveIdMissing: isEs
      ? "No se pudo identificar la unidad. Actualiza la lista."
      : "Drive identity unavailable. Refresh the list.",
    exportStartCopy: isEs ? "Iniciar copia" : "Start copy",
    exportRefreshDrives: isEs ? "Actualizar unidades" : "Refresh drives",
    exportBack: isEs ? "Volver" : "Back",
    exportMountedRW: isEs ? "Montada en lectura y escritura." : "Mounted read/write.",
    exportUnmountedOk: isEs
      ? "Volumen desmontado. Revisa las demás particiones antes de desconectar."
      : "Volume unmounted. Check other partitions before unplugging.",
    exportSharingEth: isEs ? "Compartiendo por Ethernet (LAN)" : "Sharing via Ethernet (LAN)",
    exportSharingWifi: isEs ? "Compartiendo por Wi-Fi" : "Sharing via Wi-Fi",
    exportCopyingTitle: isEs ? "Copiando a /DeckRec" : "Copying to /DeckRec",
    exportEndSharing: isEs ? "Finalizar y cerrar acceso" : "End sharing",
    exportCancelCopy: isEs ? "Cancelar copia" : "Cancel copy",
    exportDevicesLabel: isEs ? "Dispositivos" : "Devices",
    exportDownloadsLabel: isEs ? "Descargas" : "Downloads",
    exportSentLabel: isEs ? "Enviados" : "Sent",
    exportAutoCloseHint: isEs
      ? "Cierre automático al enviar todos los archivos o tras 10 min sin actividad."
      : "Closes automatically after all files are sent or 10 min idle.",
    exportDoneWifi: isEs ? "Archivos enviados. Servidor local cerrado." : "Files sent. Local server closed.",
    exportDoneCopy: isEs ? "Copia verificada con éxito." : "Copy verified successfully.",
    exportCancelled: isEs ? "Copia cancelada." : "Copy cancelled.",
    exportSelectAll: isEs ? "Seleccionar todos" : "Select all",
    exportClearAll: isEs ? "Limpiar selección" : "Clear selection",
    exportErr: {
      DISK_BUSY: isEs
        ? "Termina la grabación, compresión o transferencia antes de gestionar la unidad."
        : "Finish recording, compression or sharing first.",
      OUTPUT_DISK: isEs
        ? "Cambia la carpeta de destino antes de desmontar esta unidad."
        : "Change the recording destination before unmounting.",
      CHANGED: isEs ? "Cambió la unidad. Actualiza la lista." : "Drive changed. Refresh the list.",
      NO_UDISKS: isEs ? "UDisks o sync no están disponibles en el sistema." : "UDisks or sync is unavailable.",
      DISK_CHECK: isEs
        ? "No se pudo confirmar el estado. Actualiza antes de retirar la unidad."
        : "State unknown. Refresh before disconnecting.",
      MOUNT_FAILED: isEs
        ? "SteamOS rechazó el montaje. Revisa el sistema de archivos y apaga Windows por completo si usaste el disco allí."
        : "Mount failed. Check the filesystem and fully shut down Windows if applicable.",
      UNMOUNT_FAILED: isEs
        ? "No se pudo desmontar. Cierra los archivos abiertos y no desconectes la unidad."
        : "Unmount failed. Close open files and keep the drive connected.",
      IN_USE: isEs ? "Hay un archivo en uso." : "A file is in use.",
      NO_WIFI: isEs
        ? "Conecta la Deck a una red local (Wi-Fi o Dock Ethernet)."
        : "Connect the Deck to a local network (Wi-Fi or Dock Ethernet).",
      SAME: isEs ? "Elige otro disco. Un archivo ya está allí." : "Choose another drive. A file is already there.",
      SPACE: isEs ? "Espacio insuficiente en el destino." : "Insufficient space.",
      FAT32: isEs ? "FAT32 no admite archivos de 4 GB o más." : "FAT32 cannot store files of 4 GB or larger.",
      READ_ONLY: isEs ? "Unidad de solo lectura o sin permiso de escritura." : "Read-only drive or no write access.",
      REMOVED: isEs ? "Unidad desconectada." : "Drive disconnected.",
      HASH: isEs ? "Falló la verificación SHA-256." : "SHA-256 verification failed.",
      INVALID: isEs ? "Actualiza la lista de archivos." : "Refresh the file list.",
      BUSY: isEs ? "Ya hay una transferencia activa." : "Transfer in progress.",
    } as Record<string, string>,
  };
}

export type Strings = ReturnType<typeof buildStrings>;

let currentStrings: Strings = buildStrings(currentEs);
const listeners = new Set<() => void>();

function applySpanish(next: boolean): void {
  if (next === currentEs) return;
  currentEs = next;
  currentStrings = buildStrings(next);
  listeners.forEach((cb) => cb());
}

export function isSpanish(): boolean {
  return currentEs;
}

export function useI18n(): { isEs: boolean; T: Strings } {
  const [, setTick] = useState(0);
  useEffect(() => {
    const onChange = () => setTick((n) => n + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);
  return { isEs: currentEs, T: currentStrings };
}

export async function syncSteamLanguage(): Promise<boolean> {
  let detected = detectSpanishSync();
  try {
    const win = window as unknown as {
      SteamClient?: {
        Settings?: {
          GetCurrentLanguage?: () => Promise<string> | string;
        };
      };
      LocalizationManager?: { m_rgLocalesToUse?: string[] };
    };
    const getter = win?.SteamClient?.Settings?.GetCurrentLanguage;
    if (typeof getter === "function") {
      const lang = await Promise.resolve(getter());
      if (typeof lang === "string" && lang.trim()) {
        detected = isSpanishLocale(lang);
      }
    } else if (win?.LocalizationManager?.m_rgLocalesToUse?.[0]) {
      detected = isSpanishLocale(win.LocalizationManager.m_rgLocalesToUse[0]);
    }
  } catch {
    // keep sync fallback
  }
  applySpanish(detected);
  return detected;
}

export const T: Strings = new Proxy({} as Strings, {
  get(_target, prop) {
    return currentStrings[prop as keyof Strings];
  },
});

export function formatActualRes(width?: number, height?: number): string {
  const dims = width && height ? `${width}x${height}` : "1280x800";
  return currentEs ? `Actual (${dims})` : `Current (${dims})`;
}

export function formatStorageLabel(label: string, kind: string): string {
  if (currentEs) return label;
  if (kind === "internal" || label.startsWith("SSD Interno")) {
    return label.replace("SSD Interno", "Internal SSD");
  }
  if (kind === "removable") {
    return label.replace("(SD / Externo)", "(SD / External)");
  }
  if (kind === "custom") {
    return label.replace("Personalizada", "Custom");
  }
  return label;
}
