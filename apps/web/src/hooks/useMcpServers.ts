import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiDelete, apiGet, apiPatch, apiPost } from '../lib/api-client';
import { friendlyError } from '../lib/settings-errors';
import { storage } from '../lib/storage';

export type McpTransport = 'auto' | 'streamable-http' | 'sse';
export type McpAuthType = 'none' | 'bearer' | 'header' | 'oauth';

export interface McpToolView {
  name: string;
  title: string | null;
  description: string | null;
  exposedName: string;
  readOnly: boolean;
  destructive: boolean;
  enabled: boolean;
  autoApproved: boolean;
  offered: boolean;
  /** Write tool without "Always allow": each call asks the user in chat. */
  needsApproval: boolean;
}

export interface McpServerView {
  id: string;
  name: string;
  slug: string;
  url: string;
  transport: McpTransport;
  enabled: boolean;
  /** Connectors directory entry it came from; null for custom servers. */
  catalogId?: string | null;
  auth: { type: McpAuthType; headerName: string | null; masked: string | null };
  toolsFetchedAt: string | null;
  lastError: string | null;
  tools: McpToolView[];
}

/** Body of create/update/test. `secret` omitted on edit = keep the stored one. */
export interface McpServerInput {
  name: string;
  url: string;
  transport: McpTransport;
  auth:
    | { type: 'none' }
    | { type: 'bearer'; secret?: string }
    | { type: 'header'; headerName: string; secret?: string };
}

export type McpTestResult =
  | {
      ok: true;
      transport: 'streamable-http' | 'sse';
      tools: { name: string; description: string | null; readOnly: boolean }[];
    }
  | { ok: false; error: string };

function message(err: unknown, fallback: string): string {
  return friendlyError(err, fallback);
}

export function useMcpServers() {
  const { t } = useTranslation();
  const [servers, setServers] = useState<McpServerView[]>([]);
  const [allowPrivateNetworks, setAllowPrivateNetworks] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const replace = useCallback((server: McpServerView) => {
    setServers((list) => {
      const exists = list.some((s) => s.id === server.id);
      return exists ? list.map((s) => (s.id === server.id ? server : s)) : [...list, server];
    });
  }, []);

  const refetch = useCallback(() => {
    if (!storage.get('token')) {
      setServers([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    apiGet<{ servers: McpServerView[]; allowPrivateNetworks: boolean }>('/mcp/servers')
      .then((data) => {
        setServers(Array.isArray(data?.servers) ? data.servers : []);
        setAllowPrivateNetworks(Boolean(data?.allowPrivateNetworks));
      })
      .catch((err) => setError(message(err, t('settings.mcp.errors.load'))))
      .finally(() => setLoading(false));
  }, [t]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  const run = useCallback(
    async <T>(id: string, fn: () => Promise<T>, fallbackKey: string): Promise<T> => {
      setBusyId(id);
      setError(null);
      try {
        return await fn();
      } catch (err) {
        setError(message(err, t(fallbackKey)));
        throw err;
      } finally {
        setBusyId(null);
      }
    },
    [t]
  );

  const refreshTools = useCallback(
    (id: string) =>
      run(
        id,
        async () => {
          const res = await apiPost<{
            ok: boolean;
            error?: string;
            server: McpServerView;
          }>(`/mcp/servers/${encodeURIComponent(id)}/refresh`, {});
          replace(res.server);
          return res;
        },
        'settings.mcp.errors.test'
      ),
    [run, replace]
  );

  const createServer = useCallback(
    (input: McpServerInput) =>
      run(
        'new',
        async () => {
          const created = await apiPost<McpServerView>('/mcp/servers', input);
          replace(created);
          return created;
        },
        'settings.mcp.errors.save'
      ),
    [run, replace]
  );

  const updateServer = useCallback(
    (id: string, input: Partial<McpServerInput> & { enabled?: boolean }) =>
      run(
        id,
        async () => {
          const updated = await apiPatch<McpServerView>(
            `/mcp/servers/${encodeURIComponent(id)}`,
            input
          );
          replace(updated);
          return updated;
        },
        'settings.mcp.errors.save'
      ),
    [run, replace]
  );

  const deleteServer = useCallback(
    (id: string) =>
      run(
        id,
        async () => {
          await apiDelete(`/mcp/servers/${encodeURIComponent(id)}`);
          setServers((list) => list.filter((s) => s.id !== id));
        },
        'settings.mcp.errors.delete'
      ),
    [run]
  );

  const setTool = useCallback(
    (id: string, name: string, change: { enabled?: boolean; autoApprove?: boolean }) =>
      run(
        id,
        async () => {
          const updated = await apiPatch<McpServerView>(
            `/mcp/servers/${encodeURIComponent(id)}/tools`,
            { name, ...change }
          );
          replace(updated);
          return updated;
        },
        'settings.mcp.errors.save'
      ),
    [run, replace]
  );

  const testConfig = useCallback(
    (input: Omit<McpServerInput, 'name'>, serverId?: string) =>
      run(
        serverId ?? 'new',
        () => apiPost<McpTestResult>('/mcp/test', { ...input, ...(serverId ? { serverId } : {}) }),
        'settings.mcp.errors.test'
      ),
    [run]
  );

  return {
    servers,
    allowPrivateNetworks,
    loading,
    error,
    busyId,
    refetch,
    refreshTools,
    createServer,
    updateServer,
    deleteServer,
    setTool,
    testConfig,
  };
}
