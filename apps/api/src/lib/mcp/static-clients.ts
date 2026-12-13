/**
 * OAuth apps we registered ourselves, for MCP servers whose authorization
 * server does not allow dynamic client registration (GitHub). The credentials
 * come from the environment only; without them the matching directory entry
 * is hidden (`requiresEnv` in directory.ts) and the flow refuses as before.
 */

export interface StaticClient {
  clientId: string;
  clientSecret: string;
  /** How the token endpoint expects the secret. */
  tokenEndpointAuthMethod: 'client_secret_post' | 'client_secret_basic';
}

interface StaticClientSpec {
  /** Authorization server URL exactly as discovery reports it. */
  authServerUrl: string;
  idEnv: string;
  secretEnv: string;
  tokenEndpointAuthMethod: StaticClient['tokenEndpointAuthMethod'];
}

const SPECS: readonly StaticClientSpec[] = [
  {
    // GitHub App «Roundtable by wonder.red» (docs/connectors.md#github).
    authServerUrl: 'https://github.com/login/oauth',
    idEnv: 'GITHUB_CONNECTOR_CLIENT_ID',
    secretEnv: 'GITHUB_CONNECTOR_CLIENT_SECRET',
    tokenEndpointAuthMethod: 'client_secret_post',
  },
];

function same(a: string, b: string): boolean {
  return a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
}

export function staticClientFor(
  authServerUrl: string,
  env: NodeJS.ProcessEnv = process.env
): StaticClient | null {
  const spec = SPECS.find((s) => same(s.authServerUrl, authServerUrl));
  if (!spec) return null;
  const clientId = env[spec.idEnv]?.trim();
  const clientSecret = env[spec.secretEnv]?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, tokenEndpointAuthMethod: spec.tokenEndpointAuthMethod };
}
