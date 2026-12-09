import type { ReactNode } from 'react';
import { clsx } from 'clsx';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { SettingsGroup } from '@/components/molecules/settings-section';

/** Shown while a model list loads: one quiet row in a grouped list. */
export function ModelListSkeleton({ count: _count = 3, className }: { count?: number; className?: string }) {
  return (
    <SettingsGroup className={className} aria-busy="true">
      <div className="flex min-h-14 items-center gap-2 px-4 text-body text-muted" role="status">
        <Spinner size={14} />
        Loading models…
      </div>
    </SettingsGroup>
  );
}

/** A red line when a model list couldn't be loaded, with the reason in --muted. */
export function ModelListError({ message, className }: { message: string; className?: string }) {
  return (
    <div role="alert" className={clsx('px-1', className)}>
      <p className="text-body text-rec">Couldn't load models.</p>
      {message ? <p className="mt-0.5 text-small text-muted">{message}</p> : null}
    </div>
  );
}

/** Line above a model list: what is in use, and a text button to open the models folder. */
export function ModelManagerHeader({ status, onOpenFolder }: { status: ReactNode; onOpenFolder?: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 px-1">
      <p className="min-w-0 text-small text-muted" aria-live="polite">
        {status}
      </p>
      {onOpenFolder ? (
        <Button variant="plain" size="sm" type="button" onClick={onOpenFolder} className="-mr-3">
          Open models folder
        </Button>
      ) : null}
    </div>
  );
}
