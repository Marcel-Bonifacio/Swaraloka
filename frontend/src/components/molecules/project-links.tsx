import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { ArrowUpRight } from 'lucide-react';
import { clsx } from 'clsx';
import { SettingsGroup, SettingsRow } from '@/components/molecules/settings-section';

export const SOURCE_URL = 'https://github.com/Marcel-Bonifacio/Swaraloka';
export const ISSUES_URL = 'https://github.com/Marcel-Bonifacio/Swaraloka/issues';
export const LICENCES_URL = 'https://github.com/Marcel-Bonifacio/Swaraloka/blob/main/NOTICE.md';
export const UPSTREAM_URL = 'https://github.com/Zackriya-Solutions/meetily';

export const LINK_ERROR = "Couldn't open the link. Check your default browser and try again.";

/** Open a URL in the default browser through the native command. */
export async function openExternalLink(url: string) {
  try {
    await invoke('open_external_url', { url });
  } catch (error) {
    console.error('Failed to open external link:', error);
    toast.error(LINK_ERROR);
  }
}

/** The project rows shown in Settings > About. */
export const PROJECT_LINKS = [
  { label: 'Source code', url: SOURCE_URL },
  {
    label: 'Report a problem',
    description: 'Swaraloka has no telemetry, so problems reach us only when you report them.',
    url: ISSUES_URL,
  },
  { label: 'Licences', url: LICENCES_URL },
] as const;

/** Credit for the upstream project. */
export const UPSTREAM_CREDIT =
  "Swaraloka is a fork of Meetily by Zackriya Solutions, used under the MIT licence. It isn't affiliated with or endorsed by Zackriya Solutions.";

/**
 * Project links as a grouped list: Source code, Report a problem and Licences, each opening in
 * the browser, followed by the upstream credit. Kept under its older name (it used to be a pair
 * of cards).
 */
export function FeedbackCards({ className }: { className?: string }) {
  return (
    <div className={clsx('flex flex-col gap-3', className)}>
      <SettingsGroup>
        {PROJECT_LINKS.map((link) => (
          <SettingsRow
            key={link.url}
            label={link.label}
            description={'description' in link ? link.description : undefined}
            onClick={() => void openExternalLink(link.url)}
            chevron={false}
            control={<ArrowUpRight aria-hidden="true" className="size-4 text-muted" />}
          />
        ))}
      </SettingsGroup>
      <p className="px-1 text-small text-muted">
        {UPSTREAM_CREDIT}{' '}
        <button
          type="button"
          onClick={() => void openExternalLink(UPSTREAM_URL)}
          title={UPSTREAM_URL}
          className="rounded-sm text-ink underline-offset-4 hover:underline"
        >
          Meetily on GitHub
        </button>
      </p>
    </div>
  );
}
