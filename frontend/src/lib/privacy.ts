/** Types and wording for Settings › Privacy. The commands live in src-tauri/src/privacy. */

export interface PrivacyPreferences {
  deleteMeetingsAfterDays: number | null;
  deleteAudioAfterDays: number | null;
  /** Null when no choice was saved: the database stays as it is. */
  encryptMeetings: boolean | null;
}

export interface EncryptionStatus {
  available: boolean;
  encrypted: boolean;
  error: string | null;
  changed: boolean | null;
}

export interface PrivacyState {
  preferences: PrivacyPreferences;
  encryption: EncryptionStatus;
}

export interface Sweep {
  meetings: number;
  recordings: number;
}

export interface ActivityEntry {
  id: number;
  ts: string;
  actor: 'you' | 'app' | string;
  action: string;
  objectId: string | null;
  details: Record<string, unknown> | null;
  prevHash: string;
  hash: string;
}

export interface ActivityCheck {
  entries: number;
  intact: boolean;
  firstBroken: number | null;
}

export const RETENTION_CHOICES: { days: number | null; label: string }[] = [
  { days: null, label: 'Never' },
  { days: 7, label: 'After 7 days' },
  { days: 30, label: 'After 30 days' },
  { days: 90, label: 'After 90 days' },
  { days: 365, label: 'After a year' },
];

/** The select value for a number of days, adding a choice for a value set elsewhere. */
export function retentionChoices(current: number | null) {
  if (current === null || RETENTION_CHOICES.some((c) => c.days === current)) return RETENTION_CHOICES;
  return [...RETENTION_CHOICES, { days: current, label: `After ${current} days` }];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What saving a retention change will delete right away, or null when nothing. */
export function sweepSummary(sweep: Sweep): string | null {
  const parts: string[] = [];
  if (sweep.meetings) parts.push(plural(sweep.meetings, 'meeting', 'meetings'));
  if (sweep.recordings) parts.push(plural(sweep.recordings, 'recording', 'recordings'));
  return parts.length ? parts.join(' and ') : null;
}

const PROVIDERS: Record<string, string> = {
  openai: 'OpenAI',
  claude: 'Anthropic',
  anthropic: 'Anthropic',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  gemini: 'Gemini',
  'custom-openai': 'a custom server',
  ollama: 'Ollama',
  'builtin-ai': 'the built-in model',
  localWhisper: 'Whisper',
  parakeet: 'Parakeet',
  deepgram: 'Deepgram',
  elevenLabs: 'ElevenLabs',
};

/** Providers that run on this computer. Ollama counts: its address is set by the person. */
const ON_THIS_COMPUTER = new Set(['ollama', 'builtin-ai', 'localWhisper', 'parakeet']);

export const providerName = (id: unknown) => (typeof id === 'string' ? (PROVIDERS[id] ?? id) : 'a provider');

const MODEL_KINDS: Record<string, string> = {
  whisper: 'Whisper',
  parakeet: 'Parakeet',
  summary: 'summary',
};

function meetingDate(value: unknown): string {
  if (typeof value !== 'string') return 'a meeting';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'a meeting';
  return `the meeting from ${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

/** One line describing an activity entry. */
export function describeActivity(entry: Pick<ActivityEntry, 'action' | 'actor' | 'details'>): string {
  const d = entry.details ?? {};
  const auto = d.reason === 'kept long enough';
  switch (entry.action) {
    case 'meeting.deleted':
      return auto ? `Deleted ${meetingDate(d.meetingDate)}, kept long enough` : `Deleted ${meetingDate(d.meetingDate)}`;
    case 'recording.deleted':
      return auto ? 'Deleted an old recording, kept its transcript' : 'Deleted a recording, kept its transcript';
    case 'summary.requested':
      return ON_THIS_COMPUTER.has(String(d.provider))
        ? `Summarised a meeting with ${providerName(d.provider)}`
        : `Sent a transcript to ${providerName(d.provider)} for a summary`;
    case 'provider.changed':
      return d.use === 'transcription'
        ? `Transcription now uses ${providerName(d.provider)}`
        : `Summaries now use ${providerName(d.provider)}`;
    case 'key.saved':
      return `Saved an API key for ${providerName(d.provider)}`;
    case 'key.removed':
      return `Removed the API key for ${providerName(d.provider)}`;
    case 'model.downloaded':
      return `Downloaded the ${MODEL_KINDS[String(d.kind)] ?? ''} model ${String(d.model ?? '')}`
        .replace(/\s+/g, ' ')
        .trim();
    case 'retention.changed':
      return 'Changed how long meetings are kept';
    case 'encryption.on':
      return 'Turned on encryption';
    case 'encryption.off':
      return 'Turned off encryption';
    case 'activity.exported':
      return 'Exported this activity log';
    default:
      return entry.action;
  }
}

export const actorLabel = (actor: string) => (actor === 'you' ? 'You' : 'Swaraloka');

export function checkMessage(check: ActivityCheck): string {
  if (check.intact) {
    if (check.entries === 0) return 'Nothing logged yet.';
    return check.entries === 1 ? 'The one entry checks out.' : `All ${check.entries} entries check out.`;
  }
  return `Entry ${check.firstBroken} was changed or removed after it was logged.`;
}

/** Where the key is kept, in the platform's own words. */
export function keyStoreName(userAgent: string): string {
  return /Mac/i.test(userAgent)
    ? 'your Keychain'
    : /Windows/i.test(userAgent)
      ? 'Windows Credential Manager'
      : 'the system keychain';
}
