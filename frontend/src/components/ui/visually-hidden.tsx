import { forwardRef, type HTMLAttributes } from 'react';

/** Content for screen readers only. */
export const VisuallyHidden = forwardRef<HTMLSpanElement, HTMLAttributes<HTMLSpanElement>>(
  function VisuallyHidden({ className, ...props }, ref) {
    return <span ref={ref} className={className ? `sr-only ${className}` : 'sr-only'} {...props} />;
  },
);

export default VisuallyHidden;
