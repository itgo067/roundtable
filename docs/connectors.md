# Conectores: directorio y OAuth

Ajustes → Conectores reúne todo lo que el agente puede usar por ti:

- **Directorio**: servicios con servidor MCP remoto que se conectan con OAuth en
  una ventana emergente, sin pegar claves: la lista curada y, detrás, los que la
  sincronización diaria encuentra en el registro oficial de MCP
  ([abajo](#directorio-automático-mcp-registry)), con buscador, filtros por
  categoría y «Mostrar más». Cada tarjeta muestra el nombre real, su
  logo, la categoría y «Conectar». Logos: las marcas de Simple Icons (CC0) van
  dentro de la web (`apps/web/src/components/connectors/brand-marks.ts`,
  regenerar con `apps/web/scripts/gen-brand-logos.mjs`); las que no están ahí
  (monday, Granola, Canva, y las del registro) las sirve el API
  en `GET /mcp/directory/:id/icon` (`apps/api/src/lib/mcp/icons.ts`): solo ids
  del directorio, descarga con protección SSRF, solo PNG/JPEG/WebP/GIF/ICO
  reconocidos por sus bytes (nunca SVG), máximo 256 KB, caché en memoria de
  24 h. Si el logo no carga, salen las iniciales. Conectado, muestra cuántas herramientas tiene activas y
  «Administrar».
- **Administrar**: el mismo panel que cualquier servidor MCP (docs/mcp.md):
  pausar el conector, activar o apagar cada herramienta y, para las que pueden
  cambiar datos, «Preguntar siempre» (por defecto) o «Permitir siempre».
  «Reconectar» repite la autorización (por ejemplo, si se revocó el acceso).
- **Agregar por URL**: cualquier servidor MCP remoto que implemente OAuth según la
  especificación de autorización de MCP.
- **Tus otros conectores**: Google Calendar (docs/google-integration.md) y los
  servidores agregados por URL o con token.
- **Conector personalizado**: servidores MCP con token Bearer o encabezado propio
  (sin cambios).

Los conectores OAuth son filas `McpServer` con `authType = "oauth"`: herramientas,
aprobación por herramienta, límites y guardia SSRF son los mismos que en
[mcp.md](mcp.md).

## El catálogo

`apps/api/src/lib/mcp/directory.ts`. Regla de curaduría: solo entra un servicio
cuando (1) su documentación oficial publica el endpoint MCP remoto y (2) su
servidor de autorización anuncia `registration_endpoint` (registro dinámico,
RFC 7591), así que cualquier instancia puede conectarse sin registrar una app.
Cada entrada guarda la URL de la documentación que lo respalda. Verificado el
2026-11-09 (respuesta 401 del endpoint + metadatos `/.well-known`):

Linear, Notion, Atlassian (Jira y Confluence), Asana, ClickUp, monday.com,
Todoist, Granola, Airtable, Supabase, Neon, Hugging Face, Sentry, Cloudflare,
Netlify, Stripe, Square, Canva, Miro, Webflow, Wix y Zapier.

Atlassian, monday.com y Airtable pueden requerir que un administrador del espacio
de trabajo permita la conexión; la tarjeta lo avisa.

Fuera del catálogo, a propósito:

| Servicio | Motivo |
|----------|--------|
| GitHub, HubSpot, Box, Dropbox | sin registro dinámico: requieren una app OAuth registrada por la instancia |
| Figma, Vercel | solo aceptan clientes de su catálogo o revisados |
| Intercom | el redirect de producción debe estar en su lista permitida |
| PayPal | la ruta documentada no respondió; la vigente no está documentada |

Se pueden conectar igual con «Agregar por URL» (si aceptan nuestro cliente) o como
conector personalizado con un token.

Agregar un servicio: verifica el endpoint y el `registration_endpoint` en su
documentación oficial, añade la entrada (id estable, nombre, marca de 1 a 2 letras,
categoría, descripción ES/EN, URL, `scopes` vacío = lo que anuncia el servidor,
`docs`) y corre los tests de `apps/api/src/lib/mcp/oauth.test.ts`.

## Directorio automático (MCP Registry)

Además de la lista curada, el directorio crece solo desde el registro oficial de
MCP (`registry.modelcontextprotocol.io`, API `GET /v0.1/servers?version=latest`,
paginada con `cursor`; esquema `server.schema.json` 2025-12-11, verificado contra
su `openapi.json` el 2026-11-12). Código: `apps/api/src/lib/mcp/registry-sync.ts`
(lógica pura) y `registry.ts` (tabla, directorio, tarea diaria).

**Cómo funciona una corrida**

1. Lista todas las páginas del registro (secuencial, 30 s por página). Si una
   página falla, la corrida se aborta y queda la copia anterior.
2. Filtra cada servidor (el contenido del registro es dato no confiable): solo la
   última versión y `status = active`; un `remotes` `streamable-http` (preferido)
   o `sse` con URL https, sin credenciales, sin plantillas (`{tenant}`) ni
   `variables`, y sin encabezados obligatorios (una clave API no es «sin claves»).
   Nombre (el `title`, o el final del `name`) y descripción saneados: sin
   caracteres de control ni bidi, sin `<` `>`, espacios colapsados, 60 y 300
   caracteres como máximo. Ícono: el primer `icons[].src` https que no sea SVG
   (tema claro primero).
3. Puerta de calidad antes de probar nada: debe tener `websiteUrl` o
   repositorio; un **dominio** que publica más de 3 servidores (pasarelas,
   mercados de APIs, flotas generadas, también con un subdominio por servidor)
   queda fuera entero; **sin imitaciones de marca**: un nombre que empieza con
   una marca conocida (Google, Microsoft, Slack, GitHub, Strava…; lista en
   `PROTECTED_BRANDS`) desde un dominio que no es de esa marca queda fuera,
   salvo que diga que es de un tercero («… for HubSpot», «… by Acme»); el filtro
   también se aplica al listar filas ya guardadas. Cada tarjeta de la comunidad
   muestra «Comunidad · <dominio de quien lo publica>»; deduplicado por URL; y **la lista
   curada gana**: fuera todo servidor con el mismo host o el mismo dominio de
   proveedor (`mcp.notion.com` / `api.notion.com`) que una entrada curada.
4. Prueba cada candidato como se verificó la lista curada, con las mismas
   comprobaciones que hará `startOAuth`: petición sin credenciales (`initialize`
   por POST, o GET `text/event-stream` en SSE) → `401` → metadatos del recurso
   protegido (RFC 9728, el `resource` debe cubrir esa URL) → metadatos del
   servidor de autorización (RFC 8414 / OIDC) con endpoints https, PKCE S256 y
   `registration_endpoint`. Un `2xx` con respuesta MCP sin credenciales se guarda
   como `auth = none`. Presupuesto: hasta `MCP_REGISTRY_MAX_PROBES` por corrida
   (primero los nunca probados o con URL nueva, luego los más viejos), 8 a la
   vez, 8 s por petición, `User-Agent: Roundtable-Connectors/1.0 (MCP directory
   sync)`, siempre con `guarded-fetch.ts` y redes privadas **siempre** bloqueadas
   (aunque `MCP_ALLOW_PRIVATE_NETWORKS=true`). Sin ícono en el registro, para los
   que pasan se busca `<link rel="icon">` / `apple-touch-icon` (no SVG) en el
   `<head>` de su sitio web.
5. Reemplaza la tabla `McpRegistryServer` en una transacción. Una prueba fallida
   no borra la entrada de inmediato: se lista mientras su última prueba buena
   (`lastOkAt`) tenga menos de `MCP_REGISTRY_GRACE_DAYS` días.

**Qué ve el usuario**: `GET /mcp/directory?q=&category=&limit=&cursor=` (o
`offset`) devuelve primero las curadas, luego las del registro que el usuario ya
conectó y luego el resto en orden alfabético; `q` busca en nombre y descripción
(sin mayúsculas ni tildes), `category` filtra, `total` cuenta las coincidencias,
`nextCursor` pide la página siguiente, `categories` cuenta todo el directorio
(para los filtros) y `unlisted` lista los `catalogId` conectados que ya no están
en el directorio (la web los muestra en «Tus otros conectores»). Solo se listan
las de `auth = oauth`; las que no piden inicio de sesión, solo con
`MCP_REGISTRY_INCLUDE_OPEN=true` (y «Conectar» las guarda directo, sin ventana).
Cada entrada del registro lleva `source: 'registry'`, descripción en inglés
(`es` vacío: la web cae al inglés), categoría por palabras clave de su texto (el
registro no tiene campo de categoría; si nada coincide, `other` = «Otros»), el
sitio web como `docs` y, si hay ícono, `logo: { kind: 'img', url:
'/api/mcp/directory/<id>/icon' }` (lo sirve la ruta de íconos con
`getRegistryIconSource`). Ids `reg:<slug>` (≤ 64, estables por nombre del
registro). «Conectar» usa el mismo `POST /mcp/oauth/start { catalogId }`.
La lectura nunca llama al registro: si está caído o la base falla, el directorio
sirve las curadas y la última copia buena (caché en memoria de 5 minutos).

**Web**: buscador, chips de categoría (solo las que existen) y «Mostrar más» de
48 en 48, todo en el API (`useConnectorDirectory`: `setQuery` con espera de
250 ms, `setCategory`, `loadMore`).

**Escala (corrida real completa, 2026-11-12, sin presupuesto, 16 a la vez,
50 min)**: el registro devolvió 62.993 servidores (última versión); 38.071 con
un remoto usable; 27.282 candidatos tras la puerta de calidad. Pasaron 7.767 con
OAuth y registro dinámico (los que se listan) y 15.887 sin inicio de sesión;
3.628 fallaron (1.511 inalcanzables, 562 con 404, 354 sin registro dinámico,
222 sin metadatos OAuth, el resto errores HTTP). De los 7.767, 6.282 tienen
ícono y 2.867 caen en «Otros». Por eso los abiertos están apagados por defecto,
la búsqueda y las páginas van en el API y el presupuesto (3.000 por corrida)
reparte las pruebas en unos 9 días: la primera corrida ya lista unos 850.

**Apagar**: `MCP_REGISTRY_SYNC=false` detiene la tarea (lo ya guardado se sigue
mostrando). Para quitar las entradas del directorio: `DELETE FROM
"McpRegistryServer";`. Rollback completo en [DEPLOY.md](DEPLOY.md).

**A mano**: `pnpm --filter @chat/api exec tsx scripts/sync-mcp-registry.ts
[--dry-run] [--no-db] [--max-probes N] [--list]`.

## GitHub (app propia)

El servidor MCP oficial de GitHub (`https://api.githubcopilot.com/mcp/`) usa
OAuth estándar (descubrimiento, PKCE S256, refresco), pero su servidor de
autorización (`https://github.com/login/oauth`) **no permite registro
dinámico**. Por eso entra con nuestra propia GitHub App, «Roundtable by
wonder.red» (organización `wonder-red`):

- Claves: `GITHUB_CONNECTOR_CLIENT_ID` y `GITHUB_CONNECTOR_CLIENT_SECRET` en el
  `.env` (distintas de `GITHUB_CLIENT_ID`/`SECRET`, que son del inicio de
  sesión). Sin las dos, la tarjeta de GitHub no aparece y `catalogId: 'github'`
  se rechaza.
- `apps/api/src/lib/mcp/static-clients.ts` asocia el servidor de autorización
  con esas variables; `startOAuth` usa ese cliente en vez de registrarse, con
  `client_secret_post`. Si el id o el secreto cambian en el entorno, la fila del
  cliente se reemplaza en el siguiente «Conectar».
- **Callback URL de la app** (Credentials / General): debe incluir
  `https://cloud.r8e.org/api/mcp/oauth/callback` y, para desarrollo,
  `http://localhost/api/mcp/oauth/callback`.
- Permisos de la app: Contents, Issues y Pull requests (lectura y escritura),
  Metadata (lectura), Email addresses (lectura); tokens de usuario que vencen
  (8 h) con refresco; sin webhook; instalable en cualquier cuenta. El usuario
  elige a qué repos da acceso al instalarla.
- Rotar el secreto: generar uno nuevo en GitHub, cambiar
  `GITHUB_CONNECTOR_CLIENT_SECRET` en el servidor, reiniciar el api, y borrar el
  viejo en GitHub. Las conexiones existentes siguen (el refresco usa el nuevo).
- Rollback: quitar las dos variables (la tarjeta desaparece; las conexiones
  hechas dejan de refrescar y piden reconectar).

## Flujo OAuth (especificación de autorización de MCP)

1. «Conectar» abre una ventana en blanco en el mismo clic (para que el navegador
   no la bloquee) y llama a `POST /api/mcp/oauth/start` con
   `{ catalogId }`, `{ url, name }` o `{ serverId }` (reconectar).
2. La API descubre el servidor de autorización: metadatos del recurso protegido
   (RFC 9728) y luego metadatos del servidor (RFC 8414 / OIDC). Exige PKCE S256.
3. Registro dinámico (RFC 7591) una sola vez por servidor de autorización y URI de
   redirección (`McpOAuthClient`, compartido por la instancia, cliente público
   `token_endpoint_auth_method = none`; si el servidor devuelve un secreto, se
   guarda cifrado).
4. Se genera `state` (32 bytes aleatorios) y el verificador PKCE. En la base solo
   queda el SHA-256 del `state` y el verificador cifrado (`McpOAuthFlow`, vence en
   10 minutos, de un solo uso). El `state` también va en una cookie `HttpOnly`
   (`r8e_mcp_oauth`, `SameSite=Lax`, ruta `/api/mcp/oauth`) que ata el flujo al
   navegador que lo empezó. La URL de autorización lleva `resource` (RFC 8707)
   para que el token quede atado a ese servidor.
5. El proveedor redirige a `GET /api/mcp/oauth/callback`. La API verifica cookie =
   `state`, consume el flujo, canjea el código con el verificador, guarda los
   tokens cifrados con `@chat/crypto` (`McpOAuthGrant`), crea o actualiza el
   `McpServer` y lista sus herramientas.
6. La página del callback envía el resultado a la ventana que la abrió con
   `postMessage` dirigido solo al origen de `WEB_URL` y se cierra. Lleva su propia
   CSP (`script-src` con el hash del script, nada en línea sin hash) y
   `Cross-Origin-Opener-Policy: unsafe-none` para conservar `window.opener`. Sin
   ventana de origen, muestra un enlace de vuelta a Ajustes. La web valida el
   origen del mensaje y, además, refresca al cerrarse la ventana.

**Refresco**: antes de cada conexión (probar, listar, llamar una herramienta), si
el token vence en menos de 60 s se usa el refresh token (con rotación: se guarda el
nuevo si llega). Si el refresco falla, la herramienta devuelve «conéctalo de
nuevo» al modelo y el conector muestra el error; «Reconectar» lo arregla.

**Desconectar** («Quitar»): revoca el refresh token y el access token en el
`revocation_endpoint` (RFC 7009) si existe, y borra el servidor y sus tokens. La
revocación es de mejor esfuerzo: los datos locales se borran igual.

**Seguridad**: todas las peticiones (descubrimiento, registro, token, revocación)
pasan por el mismo fetch con guardia SSRF y límite de tamaño de respuesta que el
transporte MCP (`guarded-fetch.ts`): solo https, sin IP privadas, DNS fijado por
conexión, sin seguir redirecciones. La lista de servidores nunca devuelve tokens.

## Configuración

| Variable | Defecto | Uso |
|----------|---------|-----|
| `WEB_URL` | — | base de la URI de redirección y origen del `postMessage` |
| `MCP_OAUTH_REDIRECT_URI` | `${WEB_URL}/api/mcp/oauth/callback` | si la API se publica en otra ruta |
| `MCP_OAUTH_COOKIE_PATH` | `/api/mcp/oauth` | ruta pública de la cookie del flujo |

| `MCP_REGISTRY_SYNC` | `true` | `false` apaga la sincronización con el MCP Registry |
| `MCP_REGISTRY_URL` | `https://registry.modelcontextprotocol.io` | registro (o un espejo) |
| `MCP_REGISTRY_SYNC_HOURS` | `24` | horas entre corridas (también decide si está «vieja» al arrancar) |
| `MCP_REGISTRY_MAX_PROBES` | `3000` | servidores probados por corrida |
| `MCP_REGISTRY_CONCURRENCY` | `8` | pruebas a la vez (1–32) |
| `MCP_REGISTRY_INCLUDE_OPEN` | `false` | listar también los que no piden inicio de sesión |
| `MCP_REGISTRY_GRACE_DAYS` | `7` | días que una entrada sigue listada tras su última prueba buena |

`MCP_ALLOW_PRIVATE_NETWORKS=true` (solo self-host) también aplica a OAuth (no a
las pruebas del registro: esas nunca llegan a redes privadas).

## Tablas

Migración `20261113000000_mcp_oauth_connectors` (solo creación):
`McpOAuthClient`, `McpOAuthFlow`, `McpOAuthGrant` y la columna nula
`McpServer.catalogId`. Migración `20261114030000_mcp_registry_servers` (solo
creación): `McpRegistryServer`. Rollback de ambas en [DEPLOY.md](DEPLOY.md).

## Tests

- `apps/api/src/lib/mcp/oauth.test.ts`: servidor OAuth + MCP simulado
  (`__fixtures__/oauth-server.ts`): descubrimiento, registro reutilizado, PKCE,
  `resource`, `state` de un solo uso y atado al navegador, vencimiento, refresco
  con rotación, reconexión, revocación, sin registro dinámico, guardia SSRF.
- `apps/api/src/routes/mcp-oauth.test.ts`: directorio, flujo completo por HTTP
  (inicio → consentimiento → callback → servidor con herramientas → refrescar →
  quitar con revocación), CSP de la página del callback.
- `apps/api/src/lib/mcp/registry-sync.test.ts`: saneado, URLs, ids, categorías,
  íconos, filtros del registro, puerta de calidad (curadas ganan, pasarelas,
  duplicados), prueba contra los servidores OAuth y MCP simulados (con y sin
  registro dinámico, abierto, guardia SSRF, tiempo de espera, User-Agent),
  ícono del sitio, corrida completa con un registro simulado, presupuesto,
  `lastOkAt`, página fallida y corrida en seco.
- `apps/api/src/routes/mcp-directory.test.ts`: orden (curadas, conectadas,
  alfabético), búsqueda sin tildes, categoría, páginas con `cursor`/`offset`,
  abiertos solo con la variable, base caída, `unlisted`, «Conectar» con OAuth y
  sin inicio de sesión, fuente del ícono.
- `apps/web/src/hooks/useConnectorDirectory.test.ts` y
  `components/connectors/ConnectorsSection.test.tsx`: ventana emergente, origen del
  mensaje, tarjetas, «Administrar», «Agregar por URL», buscador con espera,
  filtros, «Mostrar más», texto en inglés de respaldo, conectados que salieron del
  directorio.
