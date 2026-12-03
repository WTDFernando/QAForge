'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { IntegrationKind } from '@qaforge/shared';
import { api } from '@/lib/api';

const p = (projectId: string) => `/v1/projects/${projectId}`;
const onError = (e: Error) => toast.error(e.message);

export const integrationKeys = {
  list: (projectId: string) => ['projects', projectId, 'integrations'] as const,
  tasks: (projectId: string, id: string) =>
    ['projects', projectId, 'integrations', id, 'tasks'] as const,
  links: (projectId: string, type: string, id: string) =>
    ['projects', projectId, 'external-links', type, id] as const,
};

export interface IntegrationRow {
  id: string;
  kind: IntegrationKind;
  name: string;
  /** Settings without secrets */
  config: Record<string, unknown>;
  enabled: boolean;
  hasInbound: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  createdAt: string;
  _count: { links: number };
}

export interface IntegrationTaskRow {
  id: string;
  kind: 'notify' | 'push_bug' | 'import';
  status: 'PENDING' | 'SENDING' | 'SUCCEEDED' | 'FAILED';
  attempts: number;
  error: string | null;
  result: Record<string, unknown> | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ExternalLinkRow {
  id: string;
  externalKey: string;
  url: string;
  lastSyncedAt: string;
  integration: { kind: IntegrationKind; name: string };
}

export function useIntegrations(projectId?: string) {
  return useQuery({
    queryKey: integrationKeys.list(projectId ?? ''),
    queryFn: () => api.get<IntegrationRow[]>(`${p(projectId!)}/integrations`),
    enabled: !!projectId,
  });
}

/** Create (input) or edit (id + input/enabled). Create returns the inbound URL once for trackers. */
export function useSaveIntegration(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      input,
      enabled,
    }: {
      id?: string;
      input?: Record<string, unknown>;
      enabled?: boolean;
    }) =>
      id
        ? api.patch<IntegrationRow>(`${p(projectId)}/integrations/${id}`, { input, enabled })
        : api.post<IntegrationRow & { inboundUrl: string | null }>(
            `${p(projectId)}/integrations`,
            input,
          ),
    onSuccess: () => qc.invalidateQueries({ queryKey: integrationKeys.list(projectId) }),
  });
}

export function useIntegrationAction(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      action,
      query,
    }: {
      id: string;
      action: 'test' | 'inbound-url' | 'import' | 'delete';
      query?: string;
    }) => {
      if (action === 'delete') {
        await api.delete(`${p(projectId)}/integrations/${id}`);
        return {};
      }
      return api.post<{ ok?: boolean; detail?: string; inboundUrl?: string; taskId?: string }>(
        `${p(projectId)}/integrations/${id}/${action}`,
        action === 'import' ? (query ? { query } : {}) : undefined,
      );
    },
    onSuccess: (_r, v) => {
      void qc.invalidateQueries({ queryKey: integrationKeys.list(projectId) });
      void qc.invalidateQueries({ queryKey: integrationKeys.tasks(projectId, v.id) });
    },
    onError,
  });
}

export function useIntegrationTasks(projectId: string, id: string | null) {
  return useQuery({
    queryKey: integrationKeys.tasks(projectId, id ?? ''),
    queryFn: () => api.get<IntegrationTaskRow[]>(`${p(projectId)}/integrations/${id}/tasks`),
    enabled: !!id,
    refetchInterval: (q) =>
      q.state.data?.some((t) => t.status === 'PENDING' || t.status === 'SENDING') ? 3000 : false,
  });
}

export function useExternalLinks(
  projectId: string | undefined,
  entityType: 'bug' | 'requirement',
  entityId: string | undefined,
) {
  return useQuery({
    queryKey: integrationKeys.links(projectId ?? '', entityType, entityId ?? ''),
    queryFn: () =>
      api.get<ExternalLinkRow[]>(
        `${p(projectId!)}/external-links?entityType=${entityType}&entityId=${entityId}`,
      ),
    enabled: !!projectId && !!entityId,
  });
}
