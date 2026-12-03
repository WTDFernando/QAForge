'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { CreateApiTokenInput, WebhookEndpointInput } from '@qaforge/shared';
import { api } from '@/lib/api';

const o = (orgId: string) => `/v1/orgs/${orgId}`;
const onError = (e: Error) => toast.error(e.message);

export const devKeys = {
  tokens: (orgId: string, all: boolean) => ['orgs', orgId, 'api-tokens', all] as const,
  hooks: (orgId: string) => ['orgs', orgId, 'webhooks'] as const,
  deliveries: (orgId: string, id: string) => ['orgs', orgId, 'webhooks', id, 'deliveries'] as const,
};

export interface ApiTokenRow {
  id: string;
  name: string;
  prefix: string;
  scope: 'READ' | 'WRITE';
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  user: { id: string; name: string; email: string };
}

export interface WebhookRow {
  id: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  failureCount: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  secretHint: string;
  project: { id: string; key: string; name: string } | null;
  createdAt: string;
}

export interface DeliveryRow {
  id: string;
  eventId: string;
  event: string;
  status: 'PENDING' | 'SENDING' | 'SUCCEEDED' | 'FAILED';
  attempts: number;
  nextAttemptAt: string;
  responseStatus: number | null;
  responseBody: string | null;
  error: string | null;
  durationMs: number | null;
  deliveredAt: string | null;
  createdAt: string;
  payload: unknown;
}

export function useApiTokens(orgId?: string, all = false) {
  return useQuery({
    queryKey: devKeys.tokens(orgId ?? '', all),
    queryFn: () => api.get<ApiTokenRow[]>(`${o(orgId!)}/api-tokens${all ? '?all=1' : ''}`),
    enabled: !!orgId,
  });
}

export function useCreateApiToken(orgId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateApiTokenInput) =>
      api.post<{ id: string; token: string; prefix: string }>(`${o(orgId)}/api-tokens`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['orgs', orgId, 'api-tokens'] }),
    onError,
  });
}

export function useRevokeApiToken(orgId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`${o(orgId)}/api-tokens/${id}`),
    onSuccess: () => {
      toast.success('Token revoked');
      void qc.invalidateQueries({ queryKey: ['orgs', orgId, 'api-tokens'] });
    },
    onError,
  });
}

export function useWebhooks(orgId?: string, enabled = true) {
  return useQuery({
    queryKey: devKeys.hooks(orgId ?? ''),
    queryFn: () => api.get<WebhookRow[]>(`${o(orgId!)}/webhooks`),
    enabled: !!orgId && enabled,
  });
}

export function useSaveWebhook(orgId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: Partial<WebhookEndpointInput> & { id?: string }) =>
      id
        ? api.patch<WebhookRow>(`${o(orgId)}/webhooks/${id}`, input)
        : api.post<WebhookRow & { secret: string }>(`${o(orgId)}/webhooks`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: devKeys.hooks(orgId) }),
  });
}

export function useWebhookAction(orgId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      action,
    }: {
      id: string;
      action: 'ping' | 'rotate-secret' | 'delete';
    }) => {
      if (action === 'delete') {
        await api.delete(`${o(orgId)}/webhooks/${id}`);
        return {} as { secret?: string };
      }
      return api.post<{ secret?: string; queued?: boolean }>(
        `${o(orgId)}/webhooks/${id}/${action}`,
      );
    },
    onSuccess: (_r, v) => {
      void qc.invalidateQueries({ queryKey: devKeys.hooks(orgId) });
      void qc.invalidateQueries({ queryKey: devKeys.deliveries(orgId, v.id) });
    },
    onError,
  });
}

export function useDeliveries(orgId: string, id: string | null) {
  return useQuery({
    queryKey: devKeys.deliveries(orgId, id ?? ''),
    queryFn: () => api.get<DeliveryRow[]>(`${o(orgId)}/webhooks/${id}/deliveries`),
    enabled: !!id,
    // Deliveries go out within seconds; refresh while some are pending.
    refetchInterval: (q) =>
      q.state.data?.some((d) => d.status === 'PENDING' || d.status === 'SENDING') ? 3000 : false,
  });
}

export function useRedeliver(orgId: string, endpointId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (deliveryId: string) =>
      api.post(`${o(orgId)}/webhook-deliveries/${deliveryId}/redeliver`),
    onSuccess: () => {
      toast.success('Queued again');
      void qc.invalidateQueries({ queryKey: devKeys.deliveries(orgId, endpointId) });
    },
    onError,
  });
}
