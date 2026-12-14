---
name: docx
title_es: Documentos Word (DOCX)
title_en: Word documents (DOCX)
description_es: Crea documentos Word (docx, odt, rtf) con portada, índice, tablas, imágenes, gráficos y citas APA, o rehace uno adjunto a partir de su contenido.
description_en: Creates Word documents (docx, odt, rtf) with cover, contents, tables, images, charts and APA citations, or rebuilds an attached one from its content.
source: https://github.com/anthropics/skills/tree/2c5958ecac7cee2b583967a2c4981d0f4a75c579/skills/docx
license: Apache-2.0
license_file: third-party/docx/LICENSE.txt
upstream_copyright: Anthropic, PBC
---

> Adaptado de anthropics/skills (skills/docx), Apache License 2.0. Modificado por los
> colaboradores de Roundtable: reescrito para las herramientas de Roundtable y traducido.

# Documentos Word (DOCX)

**Datos faltantes:** si te falta un dato necesario o es ambiguo (público, formato, alcance,
nombre de archivo, autor, institución, fecha, extensión...), PREGÚNTALE al usuario antes de
seguir. Nunca asumas un valor por defecto para algo que el usuario no especificó. Haz preguntas
cortas y concretas, y solo sobre lo que no puedes resolver sin su respuesta.

Objetivo: entregar un documento de Word limpio, bien estructurado y fiel a lo que pidió el
usuario, usando `create_file`.

## Antes de generar

1. Confirma **formato** (`docx` por defecto solo si el usuario dijo "Word"; `odt`, `rtf` o
   `doc` si los pide) y **nombre de archivo**. Si no los dio, pregunta.
2. Define el **tipo de documento** (`documentType`): `academic`, `report`, `business`,
   `letter` o `general`. De él sale el tema por defecto (académico → `academico`,
   informe/negocio → `moderno`, carta/general → `clasico`). Usa otro `theme` solo si el
   usuario lo pide o encaja claramente mejor.
3. Reúne los datos de portada que existan: `title`, `subtitle`, `author`, `institution`,
   `date`, `language`. Si un dato no existe, omítelo o pregunta; **nunca** escribas
   marcadores vacíos como "Autor: \_\_\_\_" o "[Nombre]".
4. Pide `toc: true` en documentos largos (más de 4 o 5 secciones) o cuando el usuario quiera
   índice.

## Cómo escribir el contenido (Markdown)

- **No repitas el título como primer encabezado:** la portada ya lo muestra. Empieza con la
  primera sección (`## Introducción`, `## Resumen`...).
- Usa la jerarquía real de encabezados (`##`, `###`); el índice se arma a partir de ellos. No
  simules títulos con negritas sueltas.
- Listas con sintaxis Markdown (`-`, `1.`); nunca pegues el carácter `•` a mano.
- Párrafos separados por una línea en blanco; no uses saltos de línea vacíos repetidos para
  "dar aire" ni tablas como separadores.
- No simules índices con puntos de relleno (`Capítulo 1 .......... 3`): pide `toc`.
- **Tablas:** encabezado claro, pocas columnas (idealmente 6 o menos), unidades en el
  encabezado (`Monto (USD)`), números alineados y con el mismo número de decimales.
- **Notas al pie:** `[^1]` en el texto y `[^1]: texto` al final.
- **Avisos:** `> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`, `> [!IMPORTANT]`, con moderación.
- **Fórmulas sencillas:** usa caracteres Unicode (x², H₂O, ≤, ±).

## Citas y referencias

- Para trabajos académicos o con fuentes, pasa `references` (id, authors, year, title,
  container, publisher, volume, issue, pages, doi, url) y cita en el texto con `[@id]` o
  `[@id, p. 12]`. La lista "Referencias" en APA 7 se genera sola: no la escribas a mano.
- Solo cita fuentes reales que hayas leído (por ejemplo con `web_search`) o que te dio el
  usuario. Nunca inventes autores, años, páginas ni DOI.

## Imágenes y gráficos

- Imágenes: pasa `images` con `id`, `url` (https directa al archivo), `caption`, `credit`,
  `license` y `sourceUrl`, y referencia con `![pie de foto](image:id)`. Prefiere archivos de
  dominio público o CC (por ejemplo URLs directas de `upload.wikimedia.org`) y registra autor y
  licencia.
- Gráficos: pasa `charts` (`bar`, `line`, `pie`, `area`, `scatter`) con `labels` y `series`, y
  referencia con `![pie](chart:id)`. Los valores deben venir de los datos del usuario o de un
  cálculo con `run_python` (Python con la biblioteca estándar, sin red ni archivos); nunca
  inventes cifras.

## Editar un documento existente

No hay edición en el lugar. Cuando el usuario adjunta un `.docx`, `.odt` u otro, recibes su
texto y tablas extraídos. Para "editarlo":

1. Lee el contenido extraído y aplica los cambios pedidos.
2. Genera un archivo **nuevo** con `create_file`, conservando la estructura y el tono del
   original salvo que te pidan cambiarlos.
3. Dile al usuario con claridad que es una versión nueva: el formato exacto del original
   (estilos propios, encabezados y pies, control de cambios, comentarios, campos) no se
   conserva. Si necesita control de cambios o comentarios de Word, explica que no puedes
   producirlos y ofrece una lista de cambios aparte.

## Después de generar

- Describe el resultado **solo** con lo que reporta la herramienta: páginas, tema, imágenes
  incrustadas y fallidas, advertencias. Si una imagen falló, dilo; nunca afirmes que está.
- Si el formato pedido (`doc`, `odt`, `rtf`) no está disponible en esta instalación, la
  herramienta lo indica: informa y ofrece `docx` o `pdf`.
- Resume en una o dos frases qué contiene; no pegues enlaces ni rutas de descarga.

## Lista de control de calidad

- [ ] Formato y nombre confirmados por el usuario.
- [ ] Sin título duplicado al inicio y sin marcadores vacíos.
- [ ] Encabezados jerárquicos coherentes; índice si es largo.
- [ ] Tablas legibles, unidades claras, cifras verificadas.
- [ ] Citas reales con `[@id]` y `references` completas.
- [ ] Resultado descrito según lo que devolvió la herramienta.
