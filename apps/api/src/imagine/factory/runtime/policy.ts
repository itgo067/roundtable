import type { ApprovalKind } from '../types';

/**
 * What a factory agent may not do without a human (design §1, «Humano en lo
 * crítico»). The computer is already isolated (own container / machine,
 * egress firewall, no secrets of the API inside), so this is about the
 * user's own things: deleting outside the project, reaching private
 * networks, reading secrets, publishing or deploying. A match does NOT
 * refuse; it asks through `ctx.approve` and runs only on a yes.
 *
 * Heuristic on purpose (a shell is Turing complete); the isolation is the
 * real boundary, this is the courtesy layer that keeps a human in the loop.
 *
 * Kinds (ApprovalKind): deleting outside the project → `destructive`;
 * reading secrets AND reaching private networks (internal services, cloud
 * metadata: both are about access the project should not have) → `secret`;
 * package / repository publishing → `publish`; deploying → `deploy`.
 */

export interface SensitiveMatch {
  kind: ApprovalKind;
  /** Spanish (neutral «tú») line for the approval card. */
  summary: string;
}

const PUBLISH = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:[\w-]+\s+)*publish\b/,
  /\bgit\s+(?:-c\s+\S+\s+)*push\b/,
  /\bgh\s+(?:release|repo\s+create|pr\s+create)\b/,
  /\b(?:twine\s+upload|cargo\s+publish|gem\s+push|dotnet\s+nuget\s+push)\b/,
];

const DEPLOY = [
  /\b(?:vercel|netlify|surge|firebase|wrangler|flyctl|fly|railway|heroku|amplify|serverless|sls|cdk|terraform|pulumi|eb)\b[^|;&\n]*\b(?:deploy|publish|up|apply|release|push)\b/,
  /\bvercel\b(?:\s+--prod\b|\s*$)/,
  /\bdocker\s+(?:image\s+)?push\b/,
  /\bmvn\s+deploy\b/,
  /\bkubectl\s+(?:apply|create|delete|rollout)\b/,
  /\b(?:scp|rsync|sftp)\b[^|;&\n]*\S+@\S+:/,
];

// A real env file (.env, api/.env.local; not .env.example/.sample/.template).
const ENV_FILE = String.raw`(?:[\w.-]*\/)*\.env(?![\w.-]*\.(?:example|sample|template)(?![\w-]))(?:\.[\w.-]+)?(?![\w.-])`;
const envRead = (pattern: string) => new RegExp(pattern.replaceAll('ENV', ENV_FILE), 'm');

/**
 * READING an env file. Naming it is not reading it: a .gitignore line or a
 * string in a script that writes files is ordinary work.
 */
const ENV_READS = [
  // A shell command that reads files, with the env file as an argument.
  envRead(
    String.raw`\b(?:cat|bat|less|more|head|tail|grep|egrep|fgrep|rg|ag|awk|sed|source|cp|mv|scp|rsync|base64|xxd|od|hexdump|strings|tar|zip|nl|tac|sort|uniq|diff|cut|jq|tr|wc|curl)\b[^\n;|&]*?(?:^|[\s'"=@])ENV(?![\w.-])`
  ),
  // «. .env», «< .env», node/bun/docker --env-file .env
  envRead(String.raw`(?:^|[;&|(\n]\s*)\.\s+['"]?ENV`),
  envRead(String.raw`<\s*['"]?ENV`),
  envRead(String.raw`--env-file[=\s]+['"]?ENV`),
  // Code that opens it: open('.env'), readFileSync(".env"), Path('.env').read_text()…
  envRead(
    String.raw`\b(?:open|readFileSync|readFile|read_text|read_bytes|loadEnvFile|dotenv_values|load_dotenv|Path|file)\s*\(\s*(?:path\s*[:=]\s*)?['"\x60]ENV['"\x60]`
  ),
  envRead(String.raw`\bconfig\s*\(\s*\{\s*path\s*:\s*['"\x60]ENV['"\x60]`),
];

const SECRET = [
  ...ENV_READS,
  // printenv / env (no command after it) in COMMAND position: «grep "\.env|x"» is not it.
  // `printenv NAME` reads one variable: only a secret-looking name asks.
  /(?:^|[;&|(\n]|\$\()\s*(?:sudo\s+)?(?:printenv|env)\s*(?:$|[|;&>)\n])/m,
  /(?:^|[;&|(\n]|\$\()\s*(?:sudo\s+)?printenv\s+[^\n;|&]*\b\w*(?:KEY|TOKEN|SECRET|PASS|PWD|CRED|AUTH|PRIVATE|SESSION|COOKIE|DATABASE_URL|DSN)\w*\b/im,
  /\bexport\s+-p\b/,
  /\/proc\/(?:self|\d+|\*)\/environ\b/,
  /(?:~|\$HOME|\/home\/dev)\/\.(?:ssh|aws|gnupg|docker|kube|config\/gh|netrc|npmrc|pypirc|git-credentials)\b/,
  /(?:^|[\s/'"])\.(?:ssh|aws|gnupg|kube)\//,
  /(?:^|[\s/'"])(?:\.netrc|\.npmrc|\.pypirc|\.git-credentials|id_rsa|id_ed25519|id_ecdsa)\b/,
  /\bgit\s+config\b[^|;&\n]*\bcredential/,
];

/** IPv4 literals of private, link-local (metadata), CGNAT and «this network» ranges. */
const PRIVATE_IP =
  /(?<![\d.])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168|169\.254|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b/;
const PRIVATE_NAMES =
  /\b(?:metadata\.google\.internal|metadata|[\w-]+\.internal|[\w-]+\.local|host\.docker\.internal)\b/;
// A network tool in COMMAND position (start of the line or after ; & | ( or
// $( , optionally after sudo/env): words inside file contents do not count.
const NET_TOOLS =
  /(?:^|[;&|(\n]|\$\()\s*(?:sudo\s+|env\s+(?:\S+=\S*\s+)*)?(?:curl|wget|nc|ncat|netcat|ssh|telnet|nmap|http|https|socat)\b/m;
/**
 * The command without the bodies of heredocs that only WRITE a file
 * (`cat > f <<EOF`, `cat <<EOF > f`, `tee f <<EOF`): that text is file
 * content, not something that runs. A heredoc fed to an interpreter
 * (`bash <<EOF`, `python3 - <<PY`) runs, so it stays.
 */
export function withoutFileHeredocs(cmd: string): string {
  return cmd.replace(
    /(^|[;&|\n]\s*)((?:cat|tee)\b[^\n]*?<<-?\s*(['"]?)(\w+)\3[^\n]*)\n[\s\S]*?\n\s*\4[ \t]*(?=\n|$)/g,
    (_m, pre: string, head: string) => `${pre}${head}`
  );
}

const RM = /\brm\s+(?:-[a-zA-Z]*\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\b([^|;&\n]*)/g;
const FIND_DELETE = /\bfind\s+(\S+)[^|;&\n]*\s-delete\b/g;

function targetsOutside(args: string, projectDir: string): boolean {
  const words = args
    .split(/\s+/)
    .map((w) => w.replace(/^['"]|['"]$/g, ''))
    .filter((w) => w && !w.startsWith('-'));
  if (words.length === 0) return false;
  return words.some((w) => {
    if (w === '/' || w === '/*' || w.startsWith('~') || /^\$\{?HOME\b/.test(w)) return true;
    if (w.split('/').includes('..')) return true;
    if (w.startsWith('/')) return w !== projectDir && !w.startsWith(`${projectDir}/`);
    if (/^\*$|^\.\/?\*?$/.test(w)) return false; // «.» / «*» inside the project: its own files
    return false;
  });
}

/**
 * The approval a command needs, or null when it may run. `projectDir` is
 * the task's dir: deleting inside it is ordinary work.
 */
export function classifyCommand(command: string, projectDir: string): SensitiveMatch | null {
  const cmd = withoutFileHeredocs(command.replace(/\\\n/g, ' '));
  for (const m of cmd.matchAll(RM)) {
    if (targetsOutside(m[1] ?? '', projectDir)) {
      return { kind: 'destructive', summary: 'Borrar archivos fuera del proyecto' };
    }
  }
  for (const m of cmd.matchAll(FIND_DELETE)) {
    if (targetsOutside(m[1] ?? '', projectDir)) {
      return { kind: 'destructive', summary: 'Borrar archivos fuera del proyecto' };
    }
  }
  if (/\b(?:mkfs|dd\s+if=|shred|wipefs)\b/.test(cmd)) {
    return { kind: 'destructive', summary: 'Ejecutar un comando destructivo' };
  }
  if (DEPLOY.some((re) => re.test(cmd))) {
    return { kind: 'deploy', summary: 'Desplegar la app fuera de tu computadora' };
  }
  if (PUBLISH.some((re) => re.test(cmd))) {
    return { kind: 'publish', summary: 'Publicar el código o un paquete' };
  }
  if (SECRET.some((re) => re.test(cmd))) {
    return { kind: 'secret', summary: 'Leer secretos o credenciales' };
  }
  if (NET_TOOLS.test(cmd) && (PRIVATE_IP.test(cmd) || PRIVATE_NAMES.test(cmd))) {
    return { kind: 'secret', summary: 'Conectarse a una red privada' };
  }
  return null;
}

/** A file whose content is a secret (fs_read asks first). Templates are fine. */
export function isSecretPath(rel: string): boolean {
  const base = rel.split('/').pop() ?? '';
  if (/^\.env(?:\.(?:example|sample|template))$/.test(base)) return false;
  if (/^\.env(?:\..+)?$/.test(base)) return true;
  if (/^(?:\.netrc|\.npmrc|\.pypirc|\.git-credentials|id_rsa|id_ed25519|id_ecdsa)$/.test(base))
    return true;
  return /(?:^|\/)\.(?:ssh|aws|gnupg)\//.test(rel);
}
