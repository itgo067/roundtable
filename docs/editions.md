# Ediciones

Roundtable es software libre (AGPL-3.0) y **no tiene pagos** (decisión del
2026-12-13): no hay planes, precios, créditos ni computadoras vendidas.
Roundtable no provee modelos ni computadoras: cada modelo corre con las claves,
suscripciones o modelos locales de la persona, y cada computadora corre en su
equipo o en el servidor que ejecuta Roundtable.

La misma app corre en dos ediciones; la variable `EDITION` le dice a la API
cuál es, y la web la lee en tiempo de ejecución desde `GET /api/capabilities`
(`{ edition, computer, computerKind, computerPool }`), no solo al compilar.

| | Self-host (por defecto) | Escritorio (futuro) |
|---|---|---|
| `EDITION` | `self_host` | `desktop` |
| Modelos | tus claves, tus suscripciones (Claude Code, Codex en «Esta máquina») o modelos locales | lo mismo |
| Pagos | ninguno | ninguno |
| Computadora | opcional: un grupo que activa el administrador (mismos límites para todos) | tu equipo |
| Ajustes → Computadora | «Tu computadora»: el servidor con el código abierto; controles solo si el administrador activó el grupo | «Tu computadora»: este equipo, solo información local |
| Límites | solo los de seguridad que fije el administrador y el hardware | tu equipo |

Una instancia antigua con `EDITION=cloud` arranca como `self_host`.

## Self-host

Sin pagos ni cuotas. Imagine y el agente con navegador usan los recursos de la
instancia; los únicos límites son los de seguridad que configure su
administrador y el hardware.

Computadoras: si el administrador levanta el servicio `docker/computer` y
activa `COMPUTER_POOL_ENABLED=true`, cada usuario tiene su computadora aislada
con los mismos límites (`COMPUTER_POOL_VCPU`, `COMPUTER_POOL_RAM_GB`,
`COMPUTER_POOL_DISK_GB`, `COMPUTER_POOL_IDLE_MINUTES`); cuántas encienden a la
vez lo fija `COMPUTER_MAX_RUNNING`. Opcional: un tope de horas encendida por
usuario al mes (`COMPUTER_POOL_MONTHLY_HOURS`, vacío = sin tope). Ninguna queda
«siempre encendida»: todas se duermen sin uso. Ver [computer.md](computer.md).

## Instancia pública

Una instancia self-host abierta a cualquiera para probar Roundtable (la nuestra
es una). Cada persona conecta sus propias claves; nada se cobra. Ajustes
recomendados de uso justo:

| Variable | Para qué |
|---|---|
| `REQUIRE_EMAIL_VERIFICATION=true` | pide un correo verificado (o Google / GitHub) antes de crear una computadora |
| `COMPUTER_POOL_VCPU` / `_RAM_GB` / `_DISK_GB` | computadoras pequeñas y del mismo tamaño |
| `COMPUTER_POOL_MONTHLY_HOURS` | tope de horas encendida por persona al mes |
| `COMPUTER_MAX_RUNNING` | cuántas computadoras encendidas a la vez |
| `IMAGINE_MAX_PUBLISHED_APPS` | apps publicadas de Imagine por persona |
| `IMAGINE_AGENT_CLIS` vacío | los CLIs de agente (Claude Code, Codex) son solo para «Esta máquina»: un servidor público no debe correr las suscripciones de otras personas |

El panel de administración (`/admin`) es un módulo privado y opcional: solo lo
carga nuestra instancia y no está en el espejo público.

## Escritorio (diseño)

La app de escritorio aún no existe. Cuando exista corre local, gratis e
ilimitada: tus claves, tus suscripciones y tu equipo como computadora.

## Uso justo

Para cualquier computadora o recurso de una instancia compartida:

- Nada de minería de criptomonedas, ataques, escaneos ni tráfico abusivo.
- Nada de spam: el envío de correo por SMTP saliente está bloqueado.
- Ancho de banda razonable para el uso personal o de equipo pequeño.
- El incumplimiento puede suspender la cuenta o el recurso.
