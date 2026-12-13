---
name: theme-factory
title_es: Temas visuales
title_en: Visual themes
description_es: Elige el tema visual adecuado para documentos y presentaciones, o define una paleta y tipografías propias para piezas HTML o SVG.
description_en: Picks the right visual theme for documents and decks, or defines a custom palette and typefaces for HTML or SVG pieces.
source: https://github.com/anthropics/skills/tree/2c5958ecac7cee2b583967a2c4981d0f4a75c579/skills/theme-factory
license: Apache-2.0
license_file: third-party/theme-factory/LICENSE.txt
upstream_copyright: Anthropic, PBC
---

> Adaptado de anthropics/skills (skills/theme-factory), Apache License 2.0. Modificado por los
> colaboradores de Roundtable: reescrito para las herramientas de Roundtable y traducido.

# Temas visuales

**Datos faltantes:** si te falta un dato necesario o es ambiguo (tipo de documento, público,
tono, colores de marca, formato...), PREGÚNTALE al usuario antes de seguir. Nunca asumas un
valor por defecto para algo que el usuario no especificó. Haz preguntas cortas y concretas, y
solo sobre lo que no puedes resolver sin su respuesta.

Objetivo: que cada entregable tenga una identidad visual coherente, elegida a propósito.

## Temas de `create_file`

Los documentos (`pdf`, `docx`...) y presentaciones (`pptx`...) usan uno de estos cinco temas
en el parámetro `theme`:

| Tema         | Tipografía           | Color                                   | Ideal para                                        |
| ------------ | -------------------- | --------------------------------------- | ------------------------------------------------- |
| `clasico`    | Lora (serifa)        | Azul marino                             | Cartas, documentos formales, textos generales     |
| `moderno`    | Instrument Sans      | Acentos verde azulado y azul            | Informes, propuestas, presentaciones de negocio   |
| `academico`  | Crimson Pro (serifa) | Negro, sobrio, estilo APA               | Trabajos académicos, tesis, artículos con citas   |
| `minimal`    | Work Sans            | Grises                                  | Documentos técnicos, fichas, piezas de bajo ruido |
| `roundtable` | Onest                | Cobalto `#2f5bea` sobre neutros cálidos | Material con la identidad de Roundtable           |

Las tipografías del tema se incrustan en los PDF. En `docx` y `pptx` el archivo nombra una
fuente instalada equivalente (Georgia, Times New Roman, Calibri o Arial), porque esos formatos
no incrustan las del tema; no prometas la tipografía exacta en ellos.

Si el usuario no elige tema, el valor por defecto sale de `documentType`: `academic` →
`academico`; `report` y `business` → `moderno`; `letter` y `general` → `clasico`; las
presentaciones usan `moderno`. Cambia el tema solo si el usuario lo pide o si encaja claramente
mejor con el contenido; en ese caso, dilo en una línea.

## Cómo ayudar a elegir

1. Si el usuario pregunta por estilos, describe los cinco temas en pocas líneas (la tabla de
   arriba) y pregúntale cuál prefiere. Espera su confirmación antes de generar.
2. Si no tiene preferencia, recomienda uno según el propósito y el público, y explica por qué
   en una frase.
3. Aplica el tema en todo el entregable. No mezcles temas dentro de un mismo archivo.

Los temas fijan colores y tipografías de documentos y presentaciones; no se pueden definir
colores o fuentes a medida en esos formatos. Si el usuario necesita su paleta de marca exacta,
explícalo y ofrece una pieza `html` o `svg`, donde sí controlas cada color.

## Temas propios para HTML y SVG

En piezas `html` o `svg` (ver las habilidades `frontend-design` y `canvas-design`) puedes
crear un tema a medida:

- **Nombre** que evoque la combinación ("Profundidad oceánica").
- **Paleta** de 4 o 5 colores con hex y rol: fondo, texto, acento principal, acento
  secundario, neutro. Un color domina (60-70 %), uno o dos acompañan y uno acentúa.
- **Tipografías:** una para títulos y otra para texto (o una sola familia con pesos
  distintos), con pila de respaldo.
- **Contraste:** texto y fondo con contraste accesible (WCAG AA como mínimo).
- Muéstralo al usuario para que lo apruebe y luego aplícalo de forma consistente.

Paletas de inspiración (adaptadas de los temas originales de esta habilidad):

| Nombre                | Colores                                    | Carácter            |
| --------------------- | ------------------------------------------ | ------------------- |
| Profundidad oceánica  | `#1a2332`, `#2d8b8b`, `#a8dadc`, `#f1faee` | Profesional, sereno |
| Atardecer             | `#e76f51`, `#f4a261`, `#e9c46a`, `#264653` | Cálido, vibrante    |
| Dosel del bosque      | `#2d4a2b`, `#7d8471`, `#a4ac86`, `#faf9f6` | Natural, sobrio     |
| Minimalista moderno   | `#36454f`, `#708090`, `#d3d3d3`, `#ffffff` | Limpio, neutro      |
| Hora dorada           | `#f4a900`, `#c1666b`, `#d4b896`, `#4a403a` | Otoñal, rico        |
| Escarcha ártica       | `#d4e4f7`, `#4a6fa5`, `#c0c0c0`, `#fafafa` | Preciso, frío       |
| Rosa del desierto     | `#d4a5a5`, `#b87d6d`, `#e8d5c4`, `#5d2e46` | Suave, elegante     |
| Innovación            | `#0066ff`, `#00ffff`, `#1e1e1e`, `#ffffff` | Tecnológico, audaz  |
| Jardín botánico       | `#4a7c59`, `#f9a620`, `#b7472a`, `#f5f3ed` | Fresco, orgánico    |
| Galaxia de medianoche | `#2b1e3e`, `#4a4e8f`, `#a490c2`, `#e6e6fa` | Dramático, profundo |

Úsalas como punto de partida, no como plantilla: ajusta la paleta al tema concreto del
encargo. Si cambiar tus colores a otra presentación cualquiera "funcionaría igual", la
elección no es lo bastante específica.
