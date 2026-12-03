'use client';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './button';

/** A secret shown once (token, signing secret, inbound URL), with a copy button. */
export function OneTimeSecret({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note: React.ReactNode;
}) {
  return (
    <div
      role="status"
      className="grid gap-2 rounded-lg border border-success/40 bg-success-subtle/50 p-3"
    >
      <p className="text-sm font-medium">Copy this {label} now. It won’t be shown again.</p>
      <div className="flex gap-2">
        <input
          readOnly
          value={value}
          aria-label={`New ${label}`}
          onFocus={(e) => e.target.select()}
          className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs"
        />
        <Button
          variant="outline"
          aria-label={`Copy ${label}`}
          onClick={() =>
            void navigator.clipboard.writeText(value).then(() => toast.success('Copied'))
          }
        >
          <Copy />
        </Button>
      </div>
      <div className="text-xs text-muted-foreground">{note}</div>
    </div>
  );
}
