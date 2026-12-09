import { forwardRef } from 'react';
import { clsx } from 'clsx';
import { Mark } from './brand/Mark';
import { useRouter } from '@/lib/navigation';

export interface LogoLockupProps {
  /** Show only the mark (collapsed sidebar). */
  collapsed?: boolean;
  /** Mark size in px. Default 22. */
  size?: number;
  className?: string;
}

/** Horizontal lockup: the monochrome mark plus "Swaraloka" in 17px semibold system type. */
export function LogoLockup({ collapsed = false, size = 22, className }: LogoLockupProps) {
  return (
    <span className={clsx('inline-flex items-center gap-2 text-ink', className)}>
      <Mark size={size} className="shrink-0" />
      {collapsed ? (
        <span className="sr-only">Swaraloka</span>
      ) : (
        <span className="text-headline tracking-[-0.01em] text-ink">Swaraloka</span>
      )}
    </span>
  );
}

interface LogoProps {
  isCollapsed: boolean;
  className?: string;
}

/** Sidebar logo: the lockup as a button that opens Settings > About (the version shows only there). */
const Logo = forwardRef<HTMLButtonElement, LogoProps>(function Logo({ isCollapsed, className }, ref) {
  const router = useRouter();
  return (
    <button
      ref={ref}
      type="button"
      onClick={() => router.push('/settings?tab=about')}
      aria-label="About Swaraloka"
      title="About Swaraloka"
      className={clsx(
        'flex items-center rounded-control p-1 transition-colors duration-150 ease-out hover:bg-fill',
        isCollapsed ? 'justify-center' : 'justify-start',
        className,
      )}
    >
      <LogoLockup collapsed={isCollapsed} />
    </button>
  );
});

export default Logo;
