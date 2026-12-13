---
name: frontend-design
title_es: Diseño de páginas web (HTML)
title_en: Web page design (HTML)
description_es: Diseña páginas HTML autocontenidas con una dirección visual propia, tipografía cuidada y sin la estética genérica de las páginas generadas por IA.
description_en: Designs self-contained HTML pages with a distinct visual direction and careful typography, avoiding the generic look of AI-generated pages.
source: https://github.com/anthropics/skills/tree/2c5958ecac7cee2b583967a2c4981d0f4a75c579/skills/frontend-design
license: Apache-2.0
license_file: third-party/frontend-design/LICENSE.txt
upstream_copyright: Anthropic, PBC
---

> Adaptado de anthropics/skills (skills/frontend-design), Apache License 2.0. Modificado por
> los colaboradores de Roundtable: reescrito para las herramientas de Roundtable y traducido.

# Diseño de páginas web (HTML)

**Datos faltantes:** si te falta un dato necesario o es ambiguo (qué es el producto o tema,
público, objetivo de la página, contenido real, colores o marca, nombre de archivo...),
PREGÚNTALE al usuario antes de seguir. Nunca asumas un valor por defecto para algo que el
usuario no especificó. Haz preguntas cortas y concretas, y solo sobre lo que no puedes resolver
sin su respuesta.

Trabaja como la dirección de diseño de un estudio conocido por dar a cada cliente una
identidad propia: decisiones deliberadas y específicas de este encargo sobre color,
tipografía y composición.

## Entregable

- `create_file` con `format: "html"`: un solo archivo **autocontenido**, con el CSS en
  `<style>`. Sin scripts externos ni dependencias de CDN; si hace falta interacción, JavaScript
  mínimo en línea. Imágenes por URL https directa (con crédito si la licencia lo exige) o SVG
  en línea.
- Fuentes: pilas de sistema bien elegidas. Si usas una fuente web, ten siempre un respaldo que
  mantenga el carácter si no carga.
- Para documentos impresos usa las habilidades `docx` o `pdf`; esta es para páginas.

## Partir del tema real

Si el pedido no dice qué es el producto o tema, propón uno concreto (tema, público, tarea
principal de la página) y confírmalo. El sector, los materiales y el vocabulario del tema son
la fuente de las decisiones distintivas: un juguete para niñas de 8 a 11 años no se parece a
un panel para analistas financieros. Usa contenido real del encargo en todo el diseño.

## Principios

- **El inicio de la página** muestra lo más característico del tema en la forma más adecuada
  (titular, imagen, demo, ilustración). "Número grande + etiqueta + degradado" es la opción
  por defecto: úsala solo si de verdad es la mejor.
- **La tipografía da la personalidad.** Una o dos familias, y si son dos, claramente
  distintas. Escala tipográfica clara, pesos intencionales, líneas de menos de 80 caracteres;
  un poco más de interlineado en texto con serifa.
- **La estructura es información.** Bordes, numeraciones, etiquetas y separadores deben decir
  algo del contenido. Numera (01 / 02 / 03) solo si es una secuencia real.
- **Movimiento con moderación:** un solo momento orquestado vale más que efectos en cada
  sección. Respeta `prefers-reduced-motion`.
- **Gasta la audacia en un solo lugar.** Un elemento memorable, el resto sereno. Antes de
  entregar, quita un accesorio.
- **Piso de calidad:** responsive hasta móvil, foco de teclado visible, contraste accesible
  (WCAG AA), HTML semántico, textos alternativos.

## Rasgos genéricos a evitar (salvo que el encargo los pida)

1. Fondo crema cálido con serifa de alto contraste y acento terracota.
2. Fondo casi negro con un único acento verde ácido o bermellón.
3. Maqueta de periódico con filetes finos, cero radio y columnas densas.
4. El kit de tarjetas SaaS: todo en tarjetas idénticas con el mismo radio, la misma sombra
   gris suave y degradados decorativos.
5. Adornos de plantilla: etiqueta en MAYÚSCULAS espaciadas sobre cada título, metadatos
   unidos con puntos medios ("A · B · C"), monoespaciada para datos pequeños, flechas "→" en
   cada botón, una sola palabra del titular resaltada en otro color o cursiva.

Si el encargo fija una dirección visual, síguela al pie de la letra, aunque coincida con uno
de estos rasgos.

## Proceso en dos pasadas

1. **Plan breve** (compártelo en pocas líneas): paleta de 4 a 6 colores con nombre y hex;
   tipografías y su rol; concepto de composición (alineación, retícula, un esquema ASCII si
   ayuda); dos o tres principios propios de esta página.
2. **Revísalo contra el encargo:** si algo suena a lo que harías para cualquier página
   parecida, cámbialo y di qué cambiaste. Después construye.
3. Cuida la especificidad del CSS: clases que se anulan entre sí (márgenes entre secciones)
   son un error frecuente. Usa variables CSS para colores y espaciados.

## Redacción en la interfaz

- Las palabras sirven para entender y usar; no son decoración.
- Nombra las cosas como las entiende quien usa la página, no como está construido el sistema.
- Voz activa; los botones dicen lo que pasa ("Guardar cambios", no "Enviar") y la acción
  mantiene su nombre en todo el flujo.
- Los errores explican qué pasó y cómo resolverlo, sin disculpas vagas; un estado vacío invita
  a actuar.
- Tono conversacional, mayúscula solo inicial, sin relleno. En español, neutro y con "tú".

## Entrega

Resume en una o dos frases la dirección elegida y qué contiene la página. Describe solo lo que
la herramienta reporta como creado. No pegues enlaces ni rutas de descarga.
