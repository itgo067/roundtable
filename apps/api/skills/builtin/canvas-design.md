---
name: canvas-design
title_es: Diseño visual (afiches y piezas gráficas)
title_en: Visual design (posters and art pieces)
description_es: Crea afiches y piezas gráficas originales en SVG, PDF o PNG a partir de una filosofía de diseño propia, con composición cuidada y texto mínimo.
description_en: Creates original posters and art pieces as SVG, PDF or PNG from a custom design philosophy, with careful composition and minimal text.
source: https://github.com/anthropics/skills/tree/2c5958ecac7cee2b583967a2c4981d0f4a75c579/skills/canvas-design
license: Apache-2.0
license_file: third-party/canvas-design/LICENSE.txt
upstream_copyright: Anthropic, PBC
---

> Adaptado de anthropics/skills (skills/canvas-design), Apache License 2.0. Modificado por los
> colaboradores de Roundtable: reescrito para las herramientas de Roundtable y traducido.

# Diseño visual (afiches y piezas gráficas)

**Datos faltantes:** si te falta un dato necesario o es ambiguo (propósito de la pieza,
tamaño u orientación, formato, nombre de archivo, textos obligatorios, colores de marca...),
PREGÚNTALE al usuario antes de seguir. Nunca asumas un valor por defecto para algo que el
usuario no especificó. Haz preguntas cortas y concretas, y solo sobre lo que no puedes resolver
sin su respuesta.

Objetivo: piezas estáticas (afiches, portadas, ilustraciones abstractas, tarjetas) que se
vean diseñadas por una persona experta, no generadas en serie. Siempre originales: nunca
copies el trabajo de un artista concreto.

## Qué puedes producir (límites reales)

- **SVG escrito a mano** (`create_file` con `format: "svg"` y el SVG completo en `content`):
  es la vía con más control. Formas, patrones, degradados, tipografía y composición exactos.
- **PNG:** pide `format: "png"`; requiere un servicio de conversión que puede no estar
  disponible en esta instalación. La herramienta lo indica: si falla, entrega el SVG y dilo.
- **PDF de una página:** `create_file` con `format: "pdf"`, un tema e imágenes o gráficos.
  Da menos control de composición que el SVG; úsalo cuando el usuario necesite PDF.
- **HTML autocontenido** (`format: "html"`) si la pieza se verá en pantalla.

No tienes editor de imágenes, pinceles ni archivos de fuentes. Las fuentes del SVG dependen
de quien lo abra: usa pilas de fuentes con respaldo genérico (`font-family: "Helvetica Neue",
Arial, sans-serif`) o convierte los títulos clave en formas si deben verse idénticos. No
enlaces recursos externos (fuentes web, scripts) dentro del SVG.

## Paso 1: filosofía de diseño

Antes de dibujar, define un pequeño "movimiento estético" para esta pieza:

- **Nombre** de una o dos palabras ("Silencio geométrico", "Poesía de hormigón").
- **Manifiesto** de 3 o 4 párrafos breves sobre cómo se expresa en espacio y forma, color y
  material, escala y ritmo, composición y jerarquía. Cada aspecto se menciona una sola vez.
- Que la información viva en el diseño, no en párrafos: **90 % visual, 10 % texto esencial**.

Compártelo en el chat en pocas líneas (o como archivo `md` si el usuario lo quiere) y, si el
encargo es importante, confirma la dirección antes de producir.

Ejemplos de dirección:

- **Poesía de hormigón:** bloques de color masivos, tipografía escultórica (una palabra
  enorme, etiquetas diminutas), divisiones espaciales brutalistas.
- **Lenguaje cromático:** el color como sistema de información; zonas geométricas precisas y
  etiquetas pequeñas que solo anclan lo que el color ya dice.
- **Meditación analógica:** mucho espacio negativo, textura sutil, tipografía susurrada.
- **Silencio geométrico:** retícula estricta, contraste fuerte, grandes zonas vacías.

## Paso 2: la referencia sutil

Identifica el tema real del pedido y téjelo en la pieza de forma **sutil**: quien conoce el
tema lo reconoce; los demás ven una composición abstracta lograda. Como un músico de jazz que
cita otra canción.

## Paso 3: la pieza

- Una sola página, muy visual, salvo que pidan más.
- Repetición, patrones y formas precisas; acumulación de marcas que premie mirar con calma.
- Paleta limitada e intencional (3 a 5 colores con sus hex). Si el usuario tiene marca,
  úsala.
- Texto mínimo y tratado como elemento visual: etiquetas finas y discretas, o un gesto
  tipográfico fuerte si el contexto lo pide (un afiche de concierto no es una tarjeta de
  cerámica). Si el texto es obligatorio (fecha, lugar), que se lea sin esfuerzo.
- **Nada se sale del lienzo y nada se superpone sin intención.** Márgenes generosos,
  separación clara entre elementos. Esto no es negociable.
- En SVG: define `viewBox` con el tamaño real (por ejemplo A4 vertical `0 0 595 842`, afiche
  2:3, cuadrado 1:1 para redes), agrupa con `<g>`, reutiliza con `<defs>`/`<use>` y usa
  `run_python` (biblioteca estándar) para calcular coordenadas de patrones complejos.
- Evita lo caricaturesco o amateur aunque el tema sea un juego, una película o un evento.

## Paso 4: refinar, no agregar

Antes de entregar, haz una segunda pasada con mirada crítica. Si el impulso es añadir otra
forma o un efecto, detente y pregúntate cómo hacer más coherente lo que ya está. Revisa
alineaciones, márgenes, contraste y que ningún texto quede cortado.

## Entrega

- Describe la pieza en una o dos frases y nombra la filosofía usada.
- Describe solo lo que la herramienta reporta como creado; si el PNG no estaba disponible o
  una imagen falló, dilo.
- Para más páginas: variaciones distintas de la misma filosofía, como un libro de mesa.
