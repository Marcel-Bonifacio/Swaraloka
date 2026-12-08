import { ChevronRight } from 'lucide-react';
import { Chip } from '@/components/ui/chip';
import { Progress } from '@/components/ui/progress';
import { cachedDeviceLabel, type SelectedDevices } from '@/lib/audioDevices';
import { getLanguageName } from '@/components/LanguageSelection';
import type { TranscriptModelProps } from '@/components/TranscriptSettings';
import type { CurrentMeeting } from '@/components/Sidebar/SidebarProvider';
import { textLinkClasses } from '@/components/ui/button';

/** Where the Home view is in the recording lifecycle. */
export type RecordPhase = 'idle' | 'starting' | 'recording' | 'stopping' | 'finalizing' | 'saving' | 'saved';

/** Elapsed seconds as `MM:SS`, or `H:MM:SS` from one hour. */
export function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const mm = minutes.toString().padStart(2, '0');
  const ss = seconds.toString().padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/* ------------------------------------------------------------------------------------------------
 * Recording header: "Recording" chip, the large timer, and the language and model chips.
 * ----------------------------------------------------------------------------------------------*/

const PROVIDER_NAMES: Record<string, string> = {
  parakeet: 'Parakeet',
  localWhisper: 'Whisper',
  deepgram: 'Deepgram',
  elevenLabs: 'ElevenLabs',
  groq: 'Groq',
  openai: 'OpenAI',
};

/** Short model name for a chip, for example "Parakeet" or "Whisper large-v3-turbo". */
export function transcriptionModelLabel(config: TranscriptModelProps): string {
  const provider = PROVIDER_NAMES[config.provider] ?? config.provider;
  if (config.provider === 'localWhisper' && config.model) {
    return `${provider} ${config.model.replace(/^ggml-/, '').replace(/\.bin$/, '')}`;
  }
  return provider;
}

/** Transcription language for a chip: "English", "Auto-detect" (Parakeet always detects). */
export function transcriptionLanguageLabel(config: TranscriptModelProps, language: string): string {
  if (config.provider === 'parakeet') return 'Auto-detect';
  const code = language || 'auto';
  if (code === 'auto') return 'Auto-detect';
  if (code === 'auto-translate') return 'Translate to English';
  return getLanguageName(code);
}

export function RecordingHeader({
  isPaused,
  seconds,
  config,
  language,
}: {
  isPaused: boolean;
  seconds: number;
  config: TranscriptModelProps;
  language: string;
}) {
  const elapsed = formatElapsed(seconds);
  const model = transcriptionModelLabel(config);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      {isPaused ? <Chip>Paused</Chip> : <Chip variant="rec">Recording</Chip>}
      <time
        className="text-largetitle tabular-nums text-ink"
        dateTime={`PT${Math.max(0, Math.floor(seconds))}S`}
        aria-label={`Elapsed time ${elapsed}`}
      >
        {elapsed}
      </time>
      <div className="ml-auto flex min-w-0 items-center gap-2">
        <Chip className="max-w-[12rem]" title="Transcription language">
          {transcriptionLanguageLabel(config, language)}
        </Chip>
        <Chip className="max-w-[14rem]" title={config.model ? `${model} (${config.model})` : model}>
          {model}
        </Chip>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Idle card lines.
 * ----------------------------------------------------------------------------------------------*/

/** "MacBook Pro Microphone · System audio" as one quiet text button that opens the device picker. */
export function DeviceLine({
  selectedDevices,
  onOpenPicker,
}: {
  selectedDevices: SelectedDevices;
  /** Omit to show the line as plain text. */
  onOpenPicker?: () => void;
}) {
  const mic = selectedDevices.micDevice ? cachedDeviceLabel(selectedDevices.micDevice) : 'Default microphone';
  const system = selectedDevices.systemDevice ? cachedDeviceLabel(selectedDevices.systemDevice) : 'System audio';
  const text = `${mic} · ${system}`;
  if (!onOpenPicker) {
    return <p className="truncate text-footnote text-muted">{text}</p>;
  }
  return (
    <button
      type="button"
      onClick={onOpenPicker}
      title="Choose audio devices"
      className="-mx-2 max-w-full truncate rounded-full px-2 py-0.5 text-left text-footnote text-muted transition-colors duration-150 ease-out hover:bg-fill hover:text-ink"
    >
      <span className="sr-only">Audio devices: </span>
      {text}
    </button>
  );
}

/** Shown in the idle card only when no transcription model is installed. */
export function ModelMissingLine({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <p className="text-center text-footnote text-muted">
      No transcription model. Download one in Settings.{' '}
      <button
        type="button"
        onClick={onOpenSettings}
        className={textLinkClasses}
      >
        Open Settings
      </button>
    </p>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Saving after Stop.
 * ----------------------------------------------------------------------------------------------*/

const STEP_LABELS: Partial<Record<RecordPhase, string>> = {
  stopping: 'Stopping recording…',
  finalizing: 'Finishing transcription…',
  saving: 'Saving transcript…',
  saved: 'Opening the meeting…',
};

/** "Saving recording", a thin --ink bar and the current step in --muted. */
export function ShutdownProgress({ phase }: { phase: RecordPhase }) {
  const saved = phase === 'saved';
  return (
    <div className="flex flex-col gap-3" role="status" aria-live="polite">
      <div className="flex min-w-0 items-baseline justify-between gap-4">
        <p className="text-headline text-ink">{saved ? 'Recording saved' : 'Saving recording'}</p>
        <p className="truncate text-footnote text-muted">{STEP_LABELS[phase] ?? ''}</p>
      </div>
      <Progress value={saved ? 100 : null} label={saved ? 'Recording saved' : 'Saving recording'} />
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Recent meetings under the recorder.
 * ----------------------------------------------------------------------------------------------*/

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** "Today, 21:47", "Yesterday, 09:05", "3 Dec, 14:10" or "3 Dec 2025, 14:10" (local time). */
export function recentMeetingLabel(createdAt: string | undefined, now: Date = new Date()): string | null {
  if (!createdAt) return null;
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(date);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  const day = new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' as const }),
  }).format(date);
  return `${day}, ${time}`;
}

/** The newest meetings (newest first when creation dates are known), without the placeholder entry. */
export function newestMeetings(meetings: CurrentMeeting[], limit = 5): CurrentMeeting[] {
  const list = meetings.filter((m) => !m.id.startsWith('intro-call'));
  const time = (m: CurrentMeeting) => {
    const t = m.createdAt ? Date.parse(m.createdAt) : NaN;
    return Number.isNaN(t) ? -Infinity : t;
  };
  const sorted = list.some((m) => m.createdAt) ? [...list].sort((a, b) => time(b) - time(a)) : list;
  return sorted.slice(0, limit);
}

export function RecentMeetings({
  meetings,
  onOpen,
}: {
  meetings: CurrentMeeting[];
  onOpen: (meeting: CurrentMeeting) => void;
}) {
  if (meetings.length === 0) return null;
  return (
    <section aria-labelledby="recent-meetings-heading" className="flex flex-col gap-2">
      <h2 id="recent-meetings-heading" className="text-title text-ink">
        Recent
      </h2>
      <ul className="divide-y divide-border">
        {meetings.map((meeting) => {
          const meta = recentMeetingLabel(meeting.createdAt);
          const title = meeting.title?.trim() || 'Untitled';
          return (
            <li key={meeting.id}>
              <button
                type="button"
                onClick={() => onOpen(meeting)}
                className="group -mx-3 flex min-h-14 w-[calc(100%+1.5rem)] items-center gap-3 rounded-control px-3 py-2 text-left transition-colors duration-150 ease-out hover:bg-subtle"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[15px] font-medium leading-5 text-ink">{title}</span>
                  {meta ? <span className="text-footnote tabular-nums text-muted">{meta}</span> : null}
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-visible:opacity-100"
                />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
