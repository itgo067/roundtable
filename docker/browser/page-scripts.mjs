// Functions evaluated INSIDE the page (they must be self-contained: Playwright
// serializes them). See docs/browser-agent.md («What the model sees»).

/**
 * The accessibility snapshot the model works from: the page's visible text
 * (capped) and its interactive elements, each tagged with a stable
 * `data-rt-ref` the actions target. Only the main frame is read; third-party
 * frames (ads, CAPTCHA widgets, payment fields) are never listed.
 */
export function snapshotInPage({ maxElements, maxText }) {
  const clean = (s, n = 120) =>
    String(s || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, n);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05;
  };
  const roleOf = (el) => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (['submit', 'button', 'reset', 'image'].includes(t)) return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      return 'textbox';
    }
    return tag;
  };
  const labelOf = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria) return aria;
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = by
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent || '')
        .join(' ');
      if (t.trim()) return t;
    }
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l?.textContent?.trim()) return l.textContent;
    }
    const wrap = el.closest('label');
    if (wrap?.textContent?.trim()) return wrap.textContent;
    if (el.tagName === 'INPUT' && ['submit', 'button'].includes(el.type)) return el.value;
    return (
      el.innerText ||
      el.getAttribute('placeholder') ||
      el.getAttribute('title') ||
      el.getAttribute('alt') ||
      el.querySelector?.('img[alt]')?.getAttribute('alt') ||
      el.getAttribute('name') ||
      ''
    );
  };

  const selector =
    'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=radio], [role=tab], [role=menuitem], [role=option], [role=combobox], [role=switch], [contenteditable=true]';
  const elements = [];
  let n = 0;
  for (const el of document.querySelectorAll(selector)) {
    if (elements.length >= maxElements) break;
    if (!visible(el)) continue;
    let ref = el.getAttribute('data-rt-ref');
    if (!ref) {
      ref = `e${++n}`;
      while (document.querySelector(`[data-rt-ref="${ref}"]`)) ref = `e${++n}`;
      el.setAttribute('data-rt-ref', ref);
    }
    const tag = el.tagName.toLowerCase();
    const form = el.form || el.closest('form');
    const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
    const entry = {
      ref,
      role: roleOf(el),
      name: clean(labelOf(el)),
      tag,
    };
    if (type) entry.type = type;
    const ac = el.getAttribute('autocomplete');
    if (ac) entry.autocomplete = ac.toLowerCase();
    const fieldName = el.getAttribute('name') || el.id;
    if (fieldName && (tag === 'input' || tag === 'textarea' || tag === 'select'))
      entry.field = clean(fieldName, 60);
    if (form) {
      entry.inForm = true;
      if (form.querySelector('input[type=password]')) entry.formHasPassword = true;
      const action = form.getAttribute('action');
      if (action) entry.formAction = clean(action, 120);
    }
    if (
      (tag === 'button' &&
        (el.getAttribute('type') || 'submit').toLowerCase() === 'submit' &&
        form) ||
      (tag === 'input' && ['submit', 'image'].includes(type))
    )
      entry.submit = true;
    if (tag === 'a') entry.href = clean(el.href, 200);
    if (tag === 'select')
      entry.options = [...el.options].slice(0, 20).map((o) => clean(o.textContent, 40));
    if ((tag === 'input' || tag === 'textarea') && type !== 'password' && el.value)
      entry.value = clean(el.value, 60);
    if (el.checked) entry.checked = true;
    if (el.disabled) entry.disabled = true;
    elements.push(entry);
  }

  const text = clean(document.body?.innerText || '', maxText);
  const frames = [...document.querySelectorAll('iframe')].map((f) => f.src || '');
  const captcha =
    frames.some((src) =>
      /recaptcha|hcaptcha|challenges\.cloudflare\.com|turnstile|arkoselabs|funcaptcha|captcha-delivery/i.test(
        src
      )
    ) ||
    /no soy un robot|i'?m not a robot|verify you are human|verifica que eres (un )?humano|completa el captcha|complete the captcha/i.test(
      text.slice(0, 4000)
    );
  return { title: clean(document.title, 160), text, elements, captcha };
}

/**
 * Privacy-first cookie banners: clicks the option that REJECTS (or keeps only
 * the necessary cookies) when a cookie banner is on screen. Returns the
 * label it clicked, or null. Never clicks «Accept».
 */
export function rejectCookiesInPage() {
  const reject =
    /^(rechazar|rechazar todo|rechazar todas|rechazar todas las cookies|rechazar cookies|rechazar opcionales|denegar|no aceptar|solo necesarias|solo las necesarias|solo esenciales|usar solo cookies necesarias|permitir solo las necesarias|continuar sin aceptar|reject|reject all|reject all cookies|reject optional cookies|decline|decline all|decline optional cookies|deny|deny all|refuse|refuse all|only necessary|only necessary cookies|necessary only|necessary cookies only|essential only|essential cookies only|use necessary cookies only|allow necessary only|continue without accepting|tout refuser|refuser|alle ablehnen|ablehnen|nur notwendige)$/i;
  const candidates = document.querySelectorAll('button, a, [role=button], input[type=button]');
  for (const el of candidates) {
    const label = String(el.innerText || el.value || el.getAttribute('aria-label') || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!label || label.length > 60 || !reject.test(label)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    let box = el;
    let cookieContext = false;
    for (let i = 0; i < 8 && box; i++, box = box.parentElement) {
      if (
        /cookie|consent|privacidad|privacy|rgpd|gdpr/i.test(box.innerText?.slice(0, 2000) || '')
      ) {
        cookieContext = true;
        break;
      }
    }
    if (!cookieContext) continue;
    el.click();
    return label;
  }
  return null;
}

/** Tables on the page, as plain rows (for `extract`). */
export function tablesInPage({ maxTables, maxRows }) {
  const out = [];
  for (const table of document.querySelectorAll('table')) {
    if (out.length >= maxTables) break;
    const rows = [];
    for (const tr of table.querySelectorAll('tr')) {
      if (rows.length >= maxRows) break;
      const cells = [...tr.querySelectorAll('th, td')].map((c) =>
        String(c.innerText || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80)
      );
      if (cells.some(Boolean)) rows.push(cells);
    }
    if (rows.length > 1) out.push(rows);
  }
  return out;
}
