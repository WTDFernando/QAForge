'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BUG_TRANSITIONS,
  type BugTransitions,
  type CustomFieldDef,
  type CustomFieldEntity,
  type CustomFieldInput,
  type TemplateEntity,
  type UpdateCustomFieldInput,
} from '@qaforge/shared';
import { api } from '@/lib/api';

const p = (projectId: string) => `/v1/projects/${projectId}`;
const onError = (e: Error) => toast.error(e.message);

export const customKeys = {
  fields: (projectId: string) => ['projects', projectId, 'custom-fields'] as const,
  templates: (projectId: string) => ['projects', projectId, 'templates'] as const,
  workflow: (projectId: string) => ['projects', projectId, 'bug-workflow'] as const,
};

export interface TemplateRow {
  id: string;
  entity: TemplateEntity;
  name: string;
  isDefault: boolean;
  content: Record<string, unknown> & { customFields?: Record<string, unknown> };
  updatedAt: string;
}

export interface WorkflowView {
  transitions: BugTransitions;
  isDefault: boolean;
  defaults: BugTransitions;
}

/** All of the project's fields (archived included); filter per item with `fieldsFor`. */
export function useCustomFields(projectId?: string) {
  return useQuery({
    queryKey: customKeys.fields(projectId ?? ''),
    queryFn: () => api.get<CustomFieldDef[]>(`${p(projectId!)}/custom-fields`),
    enabled: !!projectId,
    staleTime: 60_000,
  });
}

export function fieldsFor(
  all: CustomFieldDef[] | undefined,
  entity: CustomFieldEntity,
  includeArchived = false,
) {
  return (all ?? [])
    .filter((f) => f.entity === entity && (includeArchived || !f.archivedAt))
    .sort((a, b) => a.position - b.position);
}

export function useSaveField(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id?: string;
      input: CustomFieldInput | UpdateCustomFieldInput;
    }) =>
      id
        ? api.patch<CustomFieldDef>(`${p(projectId)}/custom-fields/${id}`, input)
        : api.post<CustomFieldDef>(`${p(projectId)}/custom-fields`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: customKeys.fields(projectId) }),
  });
}

export function useReorderFields(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { entity: CustomFieldEntity; ids: string[] }) =>
      api.post(`${p(projectId)}/custom-fields/reorder`, body),
    onSettled: () => qc.invalidateQueries({ queryKey: customKeys.fields(projectId) }),
    onError,
  });
}

export function useTemplates(projectId?: string, entity?: TemplateEntity) {
  return useQuery({
    queryKey: customKeys.templates(projectId ?? ''),
    queryFn: () => api.get<TemplateRow[]>(`${p(projectId!)}/templates`),
    enabled: !!projectId,
    staleTime: 60_000,
    select: entity ? (rows) => rows.filter((t) => t.entity === entity) : undefined,
  });
}

export function useSaveTemplate(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: Record<string, unknown> }) =>
      id
        ? api.patch<TemplateRow>(`${p(projectId)}/templates/${id}`, input)
        : api.post<TemplateRow>(`${p(projectId)}/templates`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: customKeys.templates(projectId) }),
  });
}

export function useDeleteTemplate(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`${p(projectId)}/templates/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: customKeys.templates(projectId) }),
    onError,
  });
}

export function useBugWorkflow(projectId?: string) {
  return useQuery({
    queryKey: customKeys.workflow(projectId ?? ''),
    queryFn: () => api.get<WorkflowView>(`${p(projectId!)}/bug-workflow`),
    enabled: !!projectId,
    staleTime: 60_000,
  });
}

/** The moves allowed in this project (the default ones until the workflow has loaded). */
export function useBugTransitions(projectId?: string): BugTransitions {
  return useBugWorkflow(projectId).data?.transitions ?? BUG_TRANSITIONS;
}

export function useSaveWorkflow(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (transitions: BugTransitions | null) =>
      api.put<WorkflowView>(
        `${p(projectId)}/bug-workflow`,
        transitions ? { transitions } : { reset: true },
      ),
    onSuccess: (data) => qc.setQueryData(customKeys.workflow(projectId), data),
  });
}
