<p align="center">
  <img src="DeckRec-Pro.png"
       width="220"
       alt="Steam Deck Recorder Logo">
</p>

<p align="center">
  <a href="https://ko-fi.com/C0C81CJ3BJ">
    <img src="https://img.shields.io/badge/♥%20Ko--fi-Support%20the%20project-5667f1?style=flat"
         alt="Buy me a coffee">
  </a>
</p>

# DeckRec Pro

> 🌐 [Read in English](README.md)

Plugin de grabación, edición y exportación inalámbrica para **Decky Loader** en Steam Deck (SteamOS). Interfaz disponible automáticamente en español o inglés según el idioma de la consola.

<p align="center">
  <a href="docs/screenshots/record.svg"><img src="docs/screenshots/record.svg" width="21%" alt="Controles de grabación y acceso con el botón trasero"></a>
  <a href="docs/screenshots/player.jpg"><img src="docs/screenshots/player.jpg" width="52%" alt="Reproducción, recorte y marcadores de video"></a>
  <a href="docs/screenshots/videos.svg"><img src="docs/screenshots/videos.svg" width="21%" alt="Biblioteca de videos"></a>
</p>

<details>
  <summary>Más en modo juego · Capturas, almacenamiento y exportación</summary>

<p align="center">
  <a href="docs/screenshots/images.svg"><img src="docs/screenshots/images.svg" width="21%" alt="Capturas y espacio por juego"></a>
  <a href="docs/screenshots/viewer.jpg"><img src="docs/screenshots/viewer.jpg" width="52%" alt="Visor de capturas con zoom y selección de portada"></a>
  <a href="docs/screenshots/export.svg"><img src="docs/screenshots/export.svg" width="21%" alt="Compartir por Wi-Fi o copiar a USB o microSD"></a>
</p>
</details>

---

## Grabación y Replay

- **Captura por hardware de bajo impacto:** Graba gameplay fluido (30, 40, 45, 60 o 90 FPS) en resolución actual o reescalada por GPU a **1080p** (sin recorte, recorte 16:9 o estirar) y **1200p**, con perfiles MP4 Alta Calidad, MP4 Ultra o MKV Master.
- **Auto-orientación y monitores externos:** Detecta automáticamente la rotación de la pantalla interna o de pantallas externas conectadas por HDMI/DisplayPort (con ajuste manual opcional).
- **Overlays y audio:** Captura opcional de estadísticas de rendimiento de Steam (FPS, RAM, VRAM, frametime) y cursor, audio del sistema y micrófono con ganancia regulable y pistas separadas.
- **Instant Replay y marcadores en vivo:** Buffer opcional de **30, 60 o 120 segundos** (solo consume recursos cuando está iniciado) y botón **★** para marcar momentos clave durante la partida.
- **Atajos configurables y Acceso Rápido:** Asigna iniciar/detener grabación (o guardar Replay) a **L4, L5, R4 o R5** de forma global o independiente por juego, además del atajo de teclado `Ctrl + Shift + F9`. Incluye opción **Acceso Rápido** para fijar DeckRec directo en la barra lateral `···`.
- **Almacenamiento flexible y recuperación:** Guarda en el SSD interno (`~/Videos/DeckRec`), tarjeta microSD o discos externos, con recuperación automática de grabaciones interrumpidas.

---

## Biblioteca, Reproductor y Edición

- **Vistas de Videos e Imágenes:** Organización por juego, filtros (todos, juego actual, comprimidos y sin comprimir), ordenación y vista previa animada opcional.
- **Reproductor fullscreen estilo Steam:** Pantalla limpia sin HUD, velocidad de reproducción (`0.5×`–`2×`), mute, saltos rápidos (`L1/R1` ±10 s, `L2/R2` ±30 s), gestión de marcadores `★`, avance fotograma a fotograma en pausa (`-1f / +1f`) y captura directa en PNG.
- **Recorte sin pérdida y GIF animado:** Marca inicio y fin para guardar un nuevo clip (o reemplazar el original) al instante sin recodificar, o exporta tramos cortos (≤ 15 s) como **GIF animado** hacia la galería de Imágenes.
- **Visor de imágenes y portadas personalizadas:** Navegación con zoom y opción para asignar cualquier foto o GIF como miniatura personalizada de un video (con restauración a miniatura automática en el menú del clip).
- **Acciones por lote (`X`) y limpieza:** Comprime en cola en segundo plano (H.265 10-bit, H.264 o preset rápido **Compartir 25MB**), **une 2 o más clips compatibles** en un solo video sin recodificar, exporta o elimina en lote. Al final de la biblioteca muestra el **Espacio por juego** con botón directo para comprimir los clips pendientes de cada título.

---

## Exportar

- **Wi-Fi / LAN sin cables:** Comparte videos, capturas y GIFs al móvil o PC mediante código **QR y PIN** en tu red local, con descarga individual o en ZIP y cierre automático al finalizar.
- **USB / microSD:** Copia verificada con SHA-256 hacia unidades externas en la carpeta `DeckRec`, con soporte para montar y desmontar volúmenes de forma segura desde el propio plugin.

---

## Instalación en Steam Deck

### Desde ZIP (sin terminal)
1. Descarga `DeckRec-Pro-v4.1.2.zip` desde la sección **Releases**.
2. En Modo Gaming ve a **Decky → Ajustes (tuerca) → Desarrollador → Instalar plugin desde archivo ZIP** y elige el archivo descargado.

### Compilación desde código fuente
Requiere `podman` y `python3` en SteamOS / Linux:
```bash
bash scripts/build_steamdeck.sh
sudo ./install.sh
```

## Créditos

Gracias a [ngryPie](https://github.com/ngrypie/DeckRec-Pro/tree/fix/egpu-render-node) por las mejoras de selección de GPU y caché de pantalla de su fork, que inspiraron la implementación de DeckRec Pro 4.1.2.
