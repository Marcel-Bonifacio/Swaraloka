import type { ReactNode } from 'react';
import { Button } from './button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './dialog';
import { Spinner } from './spinner';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  /** Text of the confirm button. Default "Confirm". */
  confirmLabel?: string;
  /** Text of the cancel button. Default "Cancel". */
  cancelLabel?: string;
  /** "danger" for destructive actions such as delete: the confirm button is a red pill. */
  tone?: 'primary' | 'danger';
  /** Shows a spinner on the confirm button and disables both buttons. */
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  children?: ReactNode;
}

/**
 * Yes/no question in a centred modal dialog (max 440px): title, one line of --muted text, and
 * Cancel (secondary) left of the confirm button. No close icon; Escape cancels. The dialog stays
 * open while `busy`.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy = false,
  onConfirm,
  children,
}: ConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-w-[440px]" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === 'danger' ? 'destructive' : 'primary'}
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void onConfirm()}
          >
            {busy ? <Spinner size={14} className="text-current" /> : null}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default ConfirmDialog;
