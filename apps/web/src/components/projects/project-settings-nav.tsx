'use client';
import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

/** Tabs under the project settings header. */
export function ProjectSettingsNav() {
  const { org, key } = useParams<{ org: string; key: string }>();
  const pathname = usePathname();
  const base = `/${org}/p/${key}/settings`;
  const tabs = [
    { href: base, label: 'General' },
    { href: `${base}/fields`, label: 'Fields & workflow' },
    { href: `${base}/integrations`, label: 'Integrations' },
  ];
  return (
    <nav className="mb-6 flex gap-1 border-b px-6 lg:px-8" aria-label="Project settings">
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={pathname === t.href ? 'page' : undefined}
          className={cn(
            '-mb-px border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground',
            pathname === t.href && 'border-primary font-medium text-foreground',
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
