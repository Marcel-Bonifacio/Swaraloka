import React from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { PermissionRowProps } from '@/types/onboarding';

/**
 * One permission (microphone or system audio) as a grouped-list row: the name and one line on
 * the left, "Allow" (or a tick once granted) on the right. Permissions is a macOS-only step, so
 * the denied state names System Settings.
 * `icon` is accepted for the props contract but not shown (no icon next to every label).
 */
export function PermissionRow({ title, description, status, isPending = false, onAction }: PermissionRowProps) {
  const isAuthorized = status === 'authorized';
  const isDenied = status === 'denied';
  const isChecking = isPending;
  const name = title.toLowerCase();

  const buttonText = isChecking ? 'Checking…' : isDenied ? 'Open System Settings' : 'Allow';
  const buttonLabel = isChecking
    ? `Checking ${name} access`
    : isDenied
    ? `Open System Settings for ${name} access`
    : `Allow ${name} access`;

  return (
    <div className="flex min-h-14 items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-body font-medium text-ink">{title}</div>
        <div className="mt-0.5 text-small" aria-live="polite">
          {isDenied ? (
            <span className="text-rec">Access is off. Turn it on in System Settings.</span>
          ) : (
            <span className="text-muted">{description}</span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center">
        {isAuthorized ? (
          <span className="flex items-center gap-1.5 text-footnote text-muted">
            <Check className="size-4 text-ok" strokeWidth={2.5} aria-hidden="true" />
            Allowed
          </span>
        ) : (
          <Button
            type="button"
            variant={isDenied ? 'plain' : 'secondary'}
            size="sm"
            onClick={onAction}
            disabled={isChecking}
            aria-label={buttonLabel}
          >
            {isChecking && <Spinner size={12} className="text-current" />}
            {buttonText}
          </Button>
        )}
      </div>
    </div>
  );
}
