import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { clsx } from 'clsx';
import { Mark } from '@/components/brand/Mark';
import { FeedbackCards } from '@/components/molecules/project-links';

/** App version from the native layer. Empty until it loads (or if it can't be read). */
export function useAppVersion() {
  const [version, setVersion] = useState<string>('');
  useEffect(() => {
    getVersion().then(setVersion).catch(console.error);
  }, []);
  return version;
}

export interface AboutProps {
  className?: string;
}

/**
 * About Swaraloka: the mark, name, version and one line, then the project rows (Source code,
 * Report a problem, Licences) and the upstream credit.
 */
export function About({ className }: AboutProps) {
  const version = useAppVersion();

  return (
    <div className={clsx('flex flex-col gap-8', className)}>
      <header className="flex flex-col items-center gap-3 pt-2 text-center">
        <Mark size={64} title="Swaraloka" className="shrink-0 text-ink" />
        <div className="flex flex-col gap-1">
          <p className="text-heading text-ink">Swaraloka</p>
          {version ? <p className="text-footnote text-muted tabular-nums">Version {version}</p> : null}
        </div>
        <p className="max-w-sm text-body text-text">Records, transcribes and summarises meetings on your computer.</p>
      </header>

      <FeedbackCards />
    </div>
  );
}

export default About;
