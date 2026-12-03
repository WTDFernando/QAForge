'use client';
import { ExternalLink } from 'lucide-react';
import { useExternalLinks } from '@/hooks/integrations';
import { KIND_LABEL } from './integration-dialog';

/** Issues in Jira/GitHub/GitLab linked to a bug or requirement. Renders nothing when there are none. */
export function ExternalLinks({
  projectId,
  entityType,
  entityId,
}: {
  projectId: string | undefined;
  entityType: 'bug' | 'requirement';
  entityId: string | undefined;
}) {
  const links = useExternalLinks(projectId, entityType, entityId);
  if (!links.data?.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Linked issues">
      {links.data.map((l) => (
        <li key={l.id}>
          <a
            href={l.url}
            target="_blank"
            rel="noreferrer noopener"
            title={`${KIND_LABEL[l.integration.kind]} · ${l.integration.name}`}
            className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 font-mono text-xs hover:bg-accent"
          >
            <span className="sr-only">{KIND_LABEL[l.integration.kind]} issue </span>
            {l.externalKey}
            <ExternalLink className="size-3 text-muted-foreground" aria-hidden />
          </a>
        </li>
      ))}
    </ul>
  );
}
