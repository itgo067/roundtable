/**
 * Acceptance criteria are written for the runtime («`cd web && npm run
 * build` sale con 0», «`GET :5173/` responde 200»). The person reads what
 * they MEAN («Compila sin errores», «La app abre»). Unknown shapes stay as
 * they are (backticks render as code).
 */
type T = (key: string, opts?: Record<string, unknown>) => string;

const CMD = '`([^`]+)`';

export function humanCriterion(text: string, t: T): string {
  const s = text.trim().replace(/\.$/, '');
  let m: RegExpExecArray | null;
  if ((m = new RegExp(`^${CMD} sale con 0$`).exec(s))) {
    const cmd = m[1]!;
    if (/\b(build|tsc)\b/.test(cmd)) return t('app.factory.crit.builds');
    if (/\b(playwright|e2e)\b/.test(cmd)) return t('app.factory.crit.e2e');
    if (/\b(test|vitest|jest)\b/.test(cmd)) return t('app.factory.crit.tests');
    if (/\b(lint|eslint)\b/.test(cmd)) return t('app.factory.crit.lint');
    return t('app.factory.crit.runs', { cmd: `\`${cmd}\`` });
  }
  if ((m = /^`(?:GET|HEAD) :(\d+)(\/[^`]*)?` responde (\d{3})(?: con `[^`]*`)?$/.exec(s))) {
    const path = m[2] ?? '/';
    if (path === '/' || path === '') return t('app.factory.crit.opens');
    if (/health/.test(path)) return t('app.factory.crit.apiUp');
    return t('app.factory.crit.answers', { path: `\`${path}\`` });
  }
  if ((m = /^`(?:POST|PUT|PATCH|DELETE) :\d+(\/[^`]*)` responde \d{3}/.exec(s)))
    return t('app.factory.crit.answers', { path: `\`${m[1]}\`` });
  if ((m = /^Captura de `[^`]+` en (escritorio|móvil|movil)$/i.exec(s)))
    return t(
      /escritorio/i.test(m[1]!) ? 'app.factory.crit.lookDesktop' : 'app.factory.crit.lookMobile'
    );
  if ((m = new RegExp(`^${CMD} existe$`).exec(s)))
    return t('app.factory.crit.exists', { file: `\`${m[1]}\`` });
  if ((m = new RegExp(`^${CMD} contiene ${CMD}$`).exec(s)))
    return t('app.factory.crit.contains', { file: `\`${m[1]}\``, what: `\`${m[2]}\`` });
  return text;
}
