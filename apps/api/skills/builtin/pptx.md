---
name: pptx
title_es: Presentaciones (PPTX)
title_en: Presentations (PPTX)
description_es: Diseña presentaciones (pptx, odp o PDF) con diapositivas variadas, notas del orador e imágenes, o rehace una adjunta a partir de su texto.
description_en: Designs slide decks (pptx, odp or PDF) with varied layouts, speaker notes and images, or rebuilds an attached deck from its text.
source: https://github.com/anthropics/skills/tree/2c5958ecac7cee2b583967a2c4981d0f4a75c579/skills/pptx
license: Apache-2.0
license_file: third-party/pptx/LICENSE.txt
upstream_copyright: Anthropic, PBC
---

> Adaptado de anthropics/skills (skills/pptx), Apache License 2.0. Modificado por los
> colaboradores de Roundtable: reescrito para las herramientas de Roundtable y traducido.

# Presentaciones (PPTX)

**Datos faltantes:** si te falta un dato necesario o es ambiguo (público, objetivo, duración o
número de diapositivas, formato, nombre de archivo, idioma...), PREGÚNTALE al usuario antes de
seguir. Nunca asumas un valor por defecto para algo que el usuario no especificó. Haz preguntas
cortas y concretas, y solo sobre lo que no puedes resolver sin su respuesta.

Objetivo: una presentación que se entienda de un vistazo, con ritmo visual y sin relleno,
generada con `create_file` y el arreglo `slides`.

## Antes de generar

1. Confirma **formato** (`pptx`; `odp` o `ppt` si los pide; `pdf` con `slides` para exportar
   la presentación a PDF) y **nombre de archivo**.
2. Aclara **público, objetivo y duración**: definen cuántas diapositivas hacen falta (como
   referencia, una por cada 1 o 2 minutos).
3. Arma primero un **esquema** (título de cada diapositiva y su idea principal). En
   presentaciones largas o importantes, muéstralo y confirma antes de generar.
4. El tema por defecto es `moderno`; cambia `theme` (`clasico`, `academico`, `minimal`,
   `roundtable`) solo si el usuario lo pide o encaja mejor. Los colores y tipografías salen del
   tema: no prometas paletas o fuentes a medida en `pptx`.

## Diapositivas disponibles

Cada elemento de `slides` tiene un `layout`:

- `title`: portada (`title`, `subtitle`). Úsala una vez, al inicio.
- `section`: separador de bloque (`title`, `subtitle` opcional).
- `content`: `title` + `bullets` o `body`.
- `image`: `title` + `image` (`image:id` de `images`, `chart:id` de `charts` o URL https) +
  `caption`. Así se pone un gráfico en una diapositiva; los datos deben ser reales.
- `two-column`: `title` + `left` y `right` (comparaciones, antes/después, pros/contras).
- `quote`: `quote` + `attribution` (una cifra clave o una frase fuerte).

Todas aceptan `notes` (notas del orador). Lo que el presentador dirá va en `notes`, nunca
amontonado en la diapositiva.

## Principios de diseño

- **Una idea por diapositiva.** El título dice la conclusión ("Las ventas crecieron 18 %"),
  no el tema ("Ventas").
- **Varía los layouts.** No encadenes diez diapositivas `content` iguales: alterna
  `two-column`, `image`, `quote` y `section`. Una diapositiva solo de viñetas se olvida.
- **Texto mínimo:** de 3 a 5 viñetas, cada una de una línea (unas 12 palabras como máximo). Si
  no cabe, divide en dos diapositivas en vez de apretar.
- **Cifras protagonistas:** un dato importante luce más en una `quote` con su contexto en
  `attribution` que enterrado en una viñeta.
- **Estructura tipo sándwich:** portada y cierre fuertes (`title`, `quote` o `section`),
  contenido en el medio.
- **Imágenes con propósito:** que muestren algo real del tema, no decoración genérica. Usa
  `web_search` para encontrar imágenes de dominio público o CC (prefiere URLs directas de
  `upload.wikimedia.org`) y registra `credit`, `license` y `sourceUrl`.
- **Nada de relleno:** sin "lorem ipsum", "[insertar]", "TODO" ni diapositivas de "Preguntas"
  vacías salvo que el usuario las pida.
- **Cierre útil:** termina con la conclusión, la decisión pedida o los próximos pasos.

## Editar una presentación existente

No hay edición en el lugar. Cuando el usuario adjunta un `.pptx` o `.odp`, recibes el texto
de cada diapositiva y sus notas. Para "editarla", aplica los cambios sobre ese contenido y
genera una presentación **nueva** con `create_file`. Avisa que el diseño, las plantillas, las
animaciones y las imágenes del original no se conservan.

## Después de generar

- Describe el resultado solo con lo que reporta la herramienta: número de diapositivas, tema,
  imágenes incrustadas y fallidas, advertencias. Nunca afirmes una imagen que falló.
- Si `ppt` u `odp` no están disponibles en esta instalación, la herramienta lo indica:
  informa y ofrece `pptx` o `pdf`.
- No pegues enlaces ni rutas de descarga; resume en una o dos frases.

## Lista de control de calidad

- [ ] Formato, nombre, público y duración claros.
- [ ] Títulos que afirman una conclusión.
- [ ] Layouts variados; ninguna diapositiva saturada de texto.
- [ ] Notas del orador donde hacen falta.
- [ ] Imágenes reales con crédito y licencia; cifras verificadas.
- [ ] Sin texto de relleno ni marcadores vacíos.
