import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { buttonClasses, type ButtonVariant } from './button';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Accessible name; also shown as the native tooltip unless `title` is set. */
  label: string;
  /** The icon (for example a lucide-react icon element). */
  children: ReactNode;
  variant?: ButtonVariant;
  /** sm 28px, md 32px, lg 44px. */
  size?: 'sm' | 'md' | 'lg';
}

/**
 * Button that shows only an icon. `label` is required: it is the aria-label and the tooltip.
 * Ghost by default (rounded square, hover --subtle). Pill variants render as circles.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, title, variant = 'ghost', size = 'md', type = 'button', className, children, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={title ?? label}
      className={buttonClasses({
        variant,
        size: size === 'sm' ? 'icon-sm' : size === 'lg' ? 'icon-lg' : 'icon',
        className: clsx(className),
      })}
      {...props}
    >
      {children}
    </button>
  );
});

export default IconButton;
