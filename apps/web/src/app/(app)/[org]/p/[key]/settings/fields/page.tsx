'use client';
import { CUSTOM_FIELD_ENTITIES, CUSTOM_FIELD_ENTITY_LABEL } from '@qaforge/shared';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/shell/page-header';
import { FieldsManager } from '@/components/customization/fields-manager';
import { TemplatesManager } from '@/components/customization/templates-manager';
import { WorkflowEditor } from '@/components/customization/workflow-editor';
import { ProjectSettingsNav } from '@/components/projects/project-settings-nav';
import { useCurrentProject } from '@/hooks/queries';
import { useCan } from '@/hooks/use-permission';

export default function FieldsSettingsPage() {
  const { project } = useCurrentProject();
  const canEdit = useCan('project:update');

  if (!project)
    return (
      <div className="p-8">
        <Skeleton className="h-8 w-64" />
      </div>
    );

  return (
    <>
      <PageHeader
        breadcrumb={
          <>
            {project.name} / Settings / <span className="text-foreground">Fields & workflow</span>
          </>
        }
        title="Project settings"
      />
      <ProjectSettingsNav />
      <div className="grid max-w-5xl gap-10 px-6 pb-10 lg:px-8">
        {!canEdit && (
          <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
            You can see this project’s setup. A QA Lead or Admin can change it.
          </p>
        )}
        <section aria-labelledby="fields-h" className="grid gap-3">
          <h2 id="fields-h" className="text-lg font-semibold">
            Custom fields
          </h2>
          <Tabs defaultValue="BUG">
            <TabsList aria-label="Item">
              {CUSTOM_FIELD_ENTITIES.map((e) => (
                <TabsTrigger key={e} value={e}>
                  {CUSTOM_FIELD_ENTITY_LABEL[e]}
                </TabsTrigger>
              ))}
            </TabsList>
            {CUSTOM_FIELD_ENTITIES.map((e) => (
              <TabsContent key={e} value={e} className="mt-3">
                <FieldsManager projectId={project.id} entity={e} canEdit={canEdit} />
              </TabsContent>
            ))}
          </Tabs>
        </section>
        <section aria-labelledby="templates-h" className="grid gap-6">
          <h2 id="templates-h" className="text-lg font-semibold">
            Templates
          </h2>
          <div className="grid gap-2">
            <h3 className="text-sm font-semibold">Bugs</h3>
            <TemplatesManager projectId={project.id} entity="BUG" canEdit={canEdit} />
          </div>
          <div className="grid gap-2">
            <h3 className="text-sm font-semibold">Test cases</h3>
            <TemplatesManager projectId={project.id} entity="TEST_CASE" canEdit={canEdit} />
          </div>
        </section>
        <section aria-labelledby="workflow-h" className="grid gap-3">
          <h2 id="workflow-h" className="text-lg font-semibold">
            Bug workflow
          </h2>
          <WorkflowEditor projectId={project.id} canEdit={canEdit} />
        </section>
      </div>
    </>
  );
}
