import type { BrowserActionInput, BrowserElement } from './driver';

/**
 * Which browser actions must wait for the user (docs/browser-agent.md,
 * «Approvals»). Logging in, submitting a form, paying / buying and entering
 * personal data ALWAYS ask, through the same per-call approval card as MCP
 * tools. Some things are never done by the agent at all:
 *
 * - typing a password, a one-time code or payment card data (the user does
 *   it; v1 stops and says so),
 * - accepting every cookie when the banner offers a way to reject them,
 * - touching a CAPTCHA.
 *
 * The model also declares what it is doing (`sensitive` in the call); the
 * stricter of its declaration and these rules wins, so a model that forgets
 * to declare a payment still has to ask.
 */

export type SensitiveKind = 'login' | 'payment' | 'submit' | 'personal_data';
export type RefusalReason = 'secret_field' | 'accept_all_cookies' | 'captcha';

export interface SensitivityVerdict {
  kind: SensitiveKind | null;
  refuse?: RefusalReason;
}

/** Stricter first: when two rules match, the first kind in this list wins. */
const ORDER: SensitiveKind[] = ['payment', 'login', 'submit', 'personal_data'];

export function stricter(a: SensitiveKind | null, b: SensitiveKind | null): SensitiveKind | null {
  if (!a) return b;
  if (!b) return a;
  return ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b;
}

const SECRET_AUTOCOMPLETE = /^(current-password|new-password|one-time-code|cc-)/;
const SECRET_NAME =
  /contrase[nñ]a|password|passwd|\bpin\b|\bcvv\b|\bcvc\b|\bcsc\b|c[oó]digo de seguridad|security code|card ?number|n[uú]mero de (la )?tarjeta|tarjeta de cr[eé]dito|credit card|caducidad|expiry|expiration|\biban\b|one[- ]time|c[oó]digo de verificaci[oó]n|verification code|2fa|\botp\b/i;

const PERSONAL_AUTOCOMPLETE =
  /^(name|honorific|given-name|additional-name|family-name|nickname|email|username|tel|street-address|address-line|address-level|postal-code|country|bday|sex|organization)/;
const PERSONAL_NAME =
  /e-?mail|correo|tel[eé]fono|phone|m[oó]vil|mobile|celular|nombre|first ?name|last ?name|full ?name|apellido|direcci[oó]n|address|calle|street|c[oó]digo postal|zip|postal|\bdni\b|\bnie\b|\bnif\b|\bcuit\b|\brut\b|\bcurp\b|pasaporte|passport|documento|birth|nacimiento|fecha de nac|usuario|user ?name|login/i;
const SEARCH_NAME = /buscar|búsqueda|search|\bq\b|query|filtrar|filter/i;

const LOOKS_PERSONAL = /[^\s@]+@[^\s@]+\.[a-z]{2,}|(?:\+?\d[\s.-]?){8,}/i;

const PAY =
  /\b(pagar|paga|pago|comprar|compra ahora|finalizar (la )?compra|realizar (el )?pedido|confirmar (el )?(pedido|compra|pago|reserva)|tramitar pedido|reservar y pagar|donar|place (your )?order|pay|buy|checkout|check out|complete (the )?(purchase|order)|submit order|confirm (order|purchase|payment|booking)|donate)\b|\b(suscri[bp]|subscri)/i;
const LOGIN =
  /\b(iniciar sesi[oó]n|inicia sesi[oó]n|acceder|ingresar|entrar|identif[ií]cate|log ?in|sign ?in|continuar con (google|apple|facebook|microsoft)|continue with (google|apple|facebook|microsoft))\b/i;
const COOKIE_ACCEPT =
  /^(aceptar|aceptar todo|aceptar todas|aceptar todas las cookies|aceptar cookies|aceptar y continuar|aceptar y cerrar|accept and continue|accept and close|acepto|permitir todo|permitir todas|accept|accept all|accept all cookies|accept cookies|allow all|allow all cookies|agree|i agree|got it|ok)$/i;
const COOKIE_REJECT =
  /^(rechazar|rechazar todo|rechazar todas|rechazar cookies|rechazar opcionales|denegar|solo necesarias|solo las necesarias|solo esenciales|usar solo cookies necesarias|continuar sin aceptar|reject|reject all|reject optional cookies|decline|decline all|deny|refuse all|only necessary|necessary only|essential only|use necessary cookies only)$/i;
const CAPTCHA = /captcha|no soy un robot|i'?m not a robot|verify you are human|verifica que eres/i;

function isSearchField(el: BrowserElement): boolean {
  return (
    el.type === 'search' ||
    el.role === 'searchbox' ||
    SEARCH_NAME.test(el.name) ||
    SEARCH_NAME.test(el.field ?? '')
  );
}

/** A field the agent must never fill (passwords, codes, card data). */
export function isSecretField(el: BrowserElement | undefined): boolean {
  if (!el) return false;
  if (el.type === 'password') return true;
  if (el.autocomplete && SECRET_AUTOCOMPLETE.test(el.autocomplete)) return true;
  return SECRET_NAME.test(el.name) || SECRET_NAME.test(el.field ?? '');
}

/**
 * Judges one action against the element it targets (from the last snapshot)
 * and the page. `elements` is the whole last snapshot (to know whether a
 * cookie banner offers a reject option); `pageText` is used only for the
 * cookie context.
 */
export function classifyAction(
  input: BrowserActionInput,
  el: BrowserElement | undefined,
  page: { elements?: readonly BrowserElement[]; text?: string } = {}
): SensitivityVerdict {
  const name = el?.name ?? '';
  if (el && CAPTCHA.test(name)) return { kind: null, refuse: 'captcha' };

  if (input.action === 'type') {
    if (isSecretField(el)) return { kind: null, refuse: 'secret_field' };
    let kind: SensitiveKind | null = null;
    const search = el ? isSearchField(el) : false;
    if (el && !search) {
      if (
        (el.autocomplete && PERSONAL_AUTOCOMPLETE.test(el.autocomplete)) ||
        el.type === 'email' ||
        el.type === 'tel' ||
        PERSONAL_NAME.test(name) ||
        PERSONAL_NAME.test(el.field ?? '')
      )
        kind = 'personal_data';
    }
    if (!search && LOOKS_PERSONAL.test(input.text ?? '')) kind = stricter(kind, 'personal_data');
    const searchForm = /search|buscar|busqueda/i.test(el?.formAction ?? '');
    if (input.submit && el?.inForm && !search && !searchForm)
      kind = stricter(kind, el.formHasPassword ? 'login' : 'submit');
    return { kind };
  }

  if (input.action === 'click' && el) {
    if (COOKIE_ACCEPT.test(name) && /cookie/i.test(page.text ?? '')) {
      const canReject = (page.elements ?? []).some((e) => COOKIE_REJECT.test(e.name));
      if (canReject) return { kind: null, refuse: 'accept_all_cookies' };
      return { kind: null };
    }
    let kind: SensitiveKind | null = null;
    if (PAY.test(name)) kind = 'payment';
    if (LOGIN.test(name) || (el.submit && el.formHasPassword)) kind = stricter(kind, 'login');
    // A search form («Buscar») is not a form the user has to approve.
    const searchForm =
      SEARCH_NAME.test(name) || /search|buscar|busqueda/i.test(el.formAction ?? '');
    if (el.submit && el.inForm && !searchForm) kind = stricter(kind, 'submit');
    return { kind };
  }

  return { kind: null };
}
