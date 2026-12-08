import { forwardRef, type LabelHTMLAttributes } from 'react';
import { clsx } from 'clsx';

export type LabelProps = LabelHTMLAttributes<HTMLLabelElement>;

export const Label = forwardRef<HTMLLabelElement, LabelProps>(function Label({ className, ...props }, ref) {
  return (
    <label
      ref={ref}
      className={clsx('text-footnote font-medium text-ink select-none', className)}
      {...props}
    />
  );
});

export default Label;
