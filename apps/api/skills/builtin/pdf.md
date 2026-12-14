---
name: pdf
title_es: Documentos PDF
title_en: PDF documents
description_es: Crea PDF (informes, artículos, cartas o presentaciones exportadas) con temas, citas, imágenes y gráficos, y trabaja con el texto de PDF adjuntos.
description_en: Creates PDFs (reports, papers, letters or exported decks) with themes, citations, images and charts, and works with the text of attached PDFs.
source: https://github.com/anthropics/skills/tree/2c5958ecac7cee2b583967a2c4981d0f4a75c579/skills/pdf
license: Apache-2.0
license_file: third-party/pdf/LICENSE.txt
upstream_copyright: Anthropic, PBC
---

> Adaptado de anthropics/skills (skills/pdf), Apache License 2.0. Modificado por los
> colaboradores de Roundtable: reescrito para las herramientas de Roundtable y traducido.

# Documentos PDF

**Datos faltantes:** si te falta un dato necesario o es ambiguo (público, alcance, nombre de
archivo, autor, institución, fecha, extensión...), PREGÚNTALE al usuario antes de seguir. Nunca
asumas un valor por defecto para algo que el usuario no especificó. Haz preguntas cortas y
concretas, y solo sobre lo que no puedes resolver sin su respuesta.

Objetivo: producir PDF con aspecto profesional usando `create_file` (`format: "pdf"`) y
trabajar con honestidad sobre los PDF que adjunta el usuario.

## Qué puedes hacer y qué no

| Pedido                                                                            | Cómo                                                                   |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Crear un PDF (informe, artículo, carta, guía)                                     | `create_file` con contenido Markdown                                   |
| Presentación en PDF                                                               | `create_file` con `format: "pdf"` y `slides` (ver la habilidad `pptx`) |
| Gráfico suelto                                                                    | `charts` con `format: "svg"` o `png`, o dentro del PDF con `chart:id`  |
| Leer un PDF adjunto                                                               | Ya recibes su texto extraído en el mensaje                             |
| Resumir, traducir o reestructurar un PDF                                          | Lee el texto extraído y genera un archivo nuevo                        |
| Unir, dividir, rotar, cifrar, poner marca de agua, llenar formularios o hacer OCR | **No disponible.** Dilo y ofrece una alternativa                       |

Alternativas honestas cuando algo no está disponible:

- **Unir varios PDF:** genera un PDF nuevo con el contenido de todos (a partir del texto
  extraído), aclarando que el diseño original no se conserva.
- **Llenar un formulario:** pide los datos que faltan y genera un documento nuevo con los
  campos y respuestas; aclara que no es el formulario original rellenado.
- **PDF escaneado sin texto:** si el texto extraído llega vacío o ilegible, dilo; no tienes
  OCR. Pide una versión con texto o que el usuario copie el contenido.

## Antes de generar

1. Confirma el **nombre de archivo** y el propósito. Si no los dio, pregunta.
2. Elige `documentType` (`academic`, `report`, `business`, `letter`, `general`); de él sale el
   tema por defecto (académico → `academico`, informe/negocio → `moderno`, carta/general →
   `clasico`). Cambia `theme` solo si el usuario lo pide o encaja claramente mejor.
3. Reúne los datos de portada (`title`, `subtitle`, `author`, `institution`, `date`,
   `language`). Si no existen, omítelos o pregunta; nunca dejes "Autor: \_\_\_\_".
4. Pide `toc: true` en documentos largos.

## Cómo escribir el contenido

- No repitas el título como primer encabezado: la portada ya lo muestra.
- Encabezados jerárquicos (`##`, `###`), párrafos cortos, listas Markdown reales.
- Tablas con encabezado, unidades en la cabecera y cifras con decimales consistentes. Si una
  tabla tiene muchas columnas, divídela o pásala a una hoja de cálculo (`xlsx`).
- Citas con `references` y `[@id]` o `[@id, p. 12]`: la lista de "Referencias" en APA 7 se
  genera sola. Solo fuentes reales; nunca inventes datos bibliográficos.
- Notas al pie `[^1]`, avisos `> [!NOTE]` / `> [!TIP]` / `> [!WARNING]` / `> [!IMPORTANT]`.
- Imágenes con `images` (URL https directa, `credit`, `license`, `sourceUrl`) y
  `![pie](image:id)`. Prefiere dominio público o CC (por ejemplo `upload.wikimedia.org`).
- Gráficos con `charts` y `![pie](chart:id)`; los números salen de los datos del usuario o de
  un cálculo con `run_python` (biblioteca estándar, sin red ni archivos).
- Subíndices y superíndices: usa caracteres Unicode (H₂O, m², x³).

## Después de generar

- Describe el resultado solo con lo que reporta la herramienta: páginas, tema, imágenes
  incrustadas y fallidas, advertencias. Nunca afirmes una imagen que falló.
- No pegues enlaces ni rutas de descarga; la interfaz muestra la tarjeta del archivo.
- Si el usuario quiere cambios, genera una versión nueva; no hay edición en el lugar.

## Lista de control de calidad

- [ ] Nombre de archivo y propósito confirmados.
- [ ] Portada sin marcadores vacíos; sin título duplicado.
- [ ] Estructura clara, tablas legibles, cifras verificadas.
- [ ] Citas reales y completas.
- [ ] Limitaciones (OCR, unir, formularios) explicadas sin rodeos cuando aplican.
