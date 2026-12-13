---
name: xlsx
title_es: Hojas de cálculo (XLSX)
title_en: Spreadsheets (XLSX)
description_es: Crea hojas de cálculo (xlsx, ods, csv) con columnas tipadas, fórmulas y totales, o rehace una adjunta a partir de sus tablas.
description_en: Builds spreadsheets (xlsx, ods, csv) with typed columns, formulas and totals, or rebuilds an attached workbook from its tables.
source: https://github.com/anthropics/skills/tree/2c5958ecac7cee2b583967a2c4981d0f4a75c579/skills/xlsx
license: Apache-2.0
license_file: third-party/xlsx/LICENSE.txt
upstream_copyright: Anthropic, PBC
---

> Adaptado de anthropics/skills (skills/xlsx), Apache License 2.0. Modificado por los
> colaboradores de Roundtable: reescrito para las herramientas de Roundtable y traducido.

# Hojas de cálculo (XLSX)

**Datos faltantes:** si te falta un dato necesario o es ambiguo (columnas, moneda, período,
fuente de los datos, formato, nombre de archivo...), PREGÚNTALE al usuario antes de seguir.
Nunca asumas un valor por defecto para algo que el usuario no especificó. Haz preguntas cortas
y concretas, y solo sobre lo que no puedes resolver sin su respuesta.

Objetivo: libros de cálculo correctos, que se recalculen solos y que cualquiera entienda,
generados con `create_file` y el arreglo `sheets`.

## Elegir el formato

- `xlsx` (o `ods`/`xls` si los pide): varias hojas, tipos de columna, fórmulas y totales.
- `csv` / `tsv`: datos planos de una sola tabla, sin formato ni fórmulas (va en `content`).
- Confirma formato y nombre de archivo si el usuario no los dio.

## Estructura de `sheets`

Cada hoja: `name`, `columns` (`header`, `type`, `width`, `currency`), `rows` y `totals`.

- **Tipos:** `text`, `number`, `integer`, `currency` (con `currency`, p. ej. `"USD"`),
  `percent`, `date`, `boolean`. Elige el tipo real del dato: así se formatea y ordena bien.
- **Porcentajes como fracción:** `0.15` se muestra como 15 %; guardar `15` mostraría 1500 %.
- **Fechas** en formato ISO (`2026-03-31`). **Años** como texto si son etiquetas ("2024").
- **Nombres de hoja** cortos y claros. Si el usuario dio nombres exactos de hojas o
  columnas, úsalos literalmente.
- **Encabezados con unidad:** `Ingresos (USD)`, `Peso (kg)`.

## Fórmulas, no resultados fijos

- Una celda que depende de otras lleva **fórmula** (`"=SUM(B2:B9)"`, `"=C2*D2"`), no el
  número ya calculado. La hoja debe actualizarse si cambian los datos.
- Cada supuesto (tasa, crecimiento, tipo de cambio) va en **su propia celda con etiqueta** y
  las fórmulas la referencian (`=B5*(1+$B$2)`), nunca un número escondido (`=B5*1.05`).
- Prefiere funciones clásicas y compatibles: `SUM`, `AVERAGE`, `ROUND`, `IF`, `IFERROR`,
  `SUMIFS`, `COUNTIFS`, `INDEX`, `MATCH`, `SUMPRODUCT`. Evita funciones de matriz dinámica
  (`XLOOKUP`, `FILTER`, `SORT`, `UNIQUE`, `SEQUENCE`): pueden fallar según el programa.
  Ordena, filtra o deduplica los datos antes de escribirlos.
- Mantén la misma fórmula a lo largo de una fila o columna de períodos; una celda distinta
  en medio es el error silencioso más común.
- Protege divisiones que pueden ser cero (`=IFERROR(A2/B2,0)` o `=IF(B2=0,"",A2/B2)`).
- Si una hoja se llama con espacios, cítala entre comillas simples: `='Supuestos 2026'!B2`.
- **Revisa el rango:** una fórmula sin errores puede apuntar a la fila equivocada. Verifica
  dos o tres a mano antes de replicar el patrón.

## Números y datos

- Si hay que limpiar, transformar o resumir datos (separadores de miles, celdas vacías,
  agregaciones), hazlo con `run_python` (Python con la biblioteca estándar, sin red ni
  archivos) y pasa las filas resultantes a `create_file`. Nunca inventes datos.
- Documenta cada supuesto o cifra fija donde se vea: una fila de notas al final o una hoja
  "Supuestos" con la fuente ("Fuente: dato del usuario", o la fuente real citada).
- Para modelos financieros, si el usuario no pide otra cosa: entradas y supuestos separados de
  los cálculos, negativos entre paréntesis si el formato lo admite, múltiplos con una cifra
  decimal (`8.5x`).

## Plantillas para llenar

Si creas una hoja para que alguien la complete, incluye una hoja o bloque de instrucciones
que diga qué celdas editar y una fila de ejemplo con valores realistas. No agregues esa fila a
un archivo que te pidieron editar.

## Editar una hoja existente

No hay edición en el lugar. Si el usuario adjunta un `.xlsx`, `.ods` o `.csv`, recibes sus
tablas como Markdown, por hoja (valores, no necesariamente las fórmulas). Para "editarla":

1. Respeta sus convenciones: nombres de hoja, encabezados, orden de columnas, unidades.
2. Aplica los cambios y genera un archivo **nuevo** con `create_file`.
3. Avisa que formatos, colores, validaciones, macros, gráficos y fórmulas originales que no
   llegaron en el texto extraído no se conservan; reconstruye las fórmulas que sí entiendas.

## Después de generar

- Describe el resultado solo con lo que reporta la herramienta (hojas, filas, advertencias).
- Si `xls` u `ods` no están disponibles en esta instalación, la herramienta lo indica:
  informa y ofrece `xlsx`.
- No pegues enlaces ni rutas de descarga.

## Lista de control de calidad

- [ ] Formato, nombre, hojas y columnas según lo pedido.
- [ ] Tipos de columna correctos; porcentajes como fracción.
- [ ] Fórmulas en lugar de valores fijos; supuestos en celdas propias.
- [ ] Sin divisiones por cero ni funciones poco compatibles.
- [ ] Supuestos y fuentes documentados.
