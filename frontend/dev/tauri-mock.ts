/**
 * Development-only stand-in for the Tauri native layer, so every screen renders in a normal browser.
 *
 * Loaded by src/main.tsx only when `import.meta.env.DEV && import.meta.env.VITE_TAURI_MOCK === '1'`
 * (`pnpm run dev:mock`, which uses `vite --mode mock` and `.env.mock`). Production builds never
 * include this file.
 *
 * Everything here is SYNTHETIC: made-up meetings, transcripts, summaries, models and devices.
 * It makes no network requests and touches no files.
 *
 * Query flags (read once, when the page loads):
 *   ?onboarding=1  show onboarding (default: onboarding is completed)
 *   ?recording=1   start with an active recording that streams transcript-update events
 *
 * It implements the shape @tauri-apps/api expects on `window.__TAURI_INTERNALS__`:
 * `invoke(cmd, args)`, `transformCallback(fn)`, `unregisterCallback(id)`, and the event plugin
 * commands `plugin:event|listen`, `plugin:event|unlisten` and `plugin:event|emit`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Args = Record<string, any>;
type Callback = (data: unknown) => void;

const DAY = 86_400_000;
const HOUR = 3_600_000;

const SENTENCES = [
  'Okay, let us get started with the weekly sync.',
  'The new onboarding flow is ready for review.',
  'We cut the model download step from three screens to one.',
  'Support tickets about setup went down by about a third.',
  'Next we need to decide whether to keep the legacy import.',
  'I would keep it for one more release and then remove it.',
  'Ana will draft the release notes by Friday.',
  'Ben is looking at the transcription speed on older laptops.',
  'The budget for next quarter stays at the current level.',
  'Can we move the design review to Tuesday afternoon?',
  'Tuesday works for me, I will send an updated invite.',
  'Any other topics before we wrap up?',
  'Thanks everyone, see you next week.',
];

const SUMMARY_MARKDOWN = `## Summary
The team reviewed the new onboarding flow and agreed to ship it in the next release.

## Decisions
- Ship the simplified **model download** step
- Keep the legacy import for one more release
- Keep the budget for next quarter flat

## Action items
| Owner | Task | Due |
| --- | --- | --- |
| Ana | Draft the release notes | Friday |
| Ben | Measure transcription speed on older laptops | Next sync |

## Follow-ups
- [x] Share the recording with the team
- [ ] Move the design review to Tuesday

> Synthetic sample data from the development mock.`;

interface MockSegment {
  id: string;
  text: string;
  timestamp: string;
  audio_start_time: number;
  audio_end_time: number;
  duration: number;
  confidence: number;
  /** 'mic' or 'system': the side of the call (recordings with both sides). */
  speaker?: string;
  speaker_id?: string;
  speaker_group?: number;
}

interface MockPerson {
  id: string;
  name: string;
  knowsVoice: boolean;
}

interface MockSummary {
  status: 'idle' | 'processing' | 'completed' | 'failed' | 'cancelled';
  start: string | null;
  data: unknown;
  error: string | null;
  timer?: ReturnType<typeof setTimeout>;
}

interface MockMeeting {
  id: string;
  title: string;
  created_at: string;
  folder_path: string;
  /** Sidebar folder (not the recording folder on disk). */
  folder_id?: string | null;
  transcripts: MockSegment[];
  summary: MockSummary;
  summaryLanguage: string | null;
}

function makeSegments(count: number, offset = 0): MockSegment[] {
  return Array.from({ length: count }, (_, i) => {
    const start = i * 7;
    return {
      id: `seg-${offset}-${i}`,
      text: SENTENCES[(i + offset) % SENTENCES.length],
      timestamp: new Date(Date.now() - (count - i) * 7000).toISOString(),
      audio_start_time: start,
      audio_end_time: start + 6,
      duration: 6,
      confidence: 0.55 + ((i * 37) % 45) / 100,
    };
  });
}

function makeMeeting(id: string, title: string, ageMs: number, segments: number, withSummary: boolean): MockMeeting {
  return {
    id,
    title,
    created_at: new Date(Date.now() - ageMs).toISOString(),
    folder_path: `/mock/recordings/${id}`,
    transcripts: makeSegments(segments, id.length),
    summary: withSummary
      ? {
          status: 'completed',
          start: new Date(Date.now() - ageMs + 60_000).toISOString(),
          data: { markdown: SUMMARY_MARKDOWN },
          error: null,
        }
      : { status: 'idle', start: null, data: null, error: null },
    summaryLanguage: null,
  };
}

function parseFlags() {
  const params = new URLSearchParams(window.location.search);
  return {
    onboarding: params.get('onboarding') === '1',
    recording: params.get('recording') === '1',
  };
}

interface MockTemplate {
  name: string;
  description: string;
  sections: { title: string; instruction: string; format: string; item_format?: string }[];
}

const BUILTIN_TEMPLATES: Record<string, MockTemplate> = {
  standard_meeting: {
    name: 'Standard Meeting Notes',
    description: 'A standard template for general meetings, focusing on key outcomes and actions.',
    sections: [
      { title: 'Summary', instruction: 'Provide a brief, one-paragraph executive summary of the entire meeting.', format: 'paragraph' },
      { title: 'Key Decisions', instruction: 'List the most important decisions made during the meeting.', format: 'list' },
      {
        title: 'Action Items',
        instruction: 'List all assigned tasks with their owners and due date.',
        format: 'list',
        item_format: '| **Owner** | Task | Due |\n| --- | --- | --- |',
      },
    ],
  },
  daily_standup: {
    name: 'Daily Standup',
    description: 'Yesterday, today and blockers for each person.',
    sections: [
      { title: 'Yesterday', instruction: 'What each person finished.', format: 'list' },
      { title: 'Today', instruction: 'What each person plans to do.', format: 'list' },
      { title: 'Blockers', instruction: 'Anything stopping progress.', format: 'list' },
    ],
  },
};

export function installTauriMock(): void {
  const w = window as any;
  if (w.__TAURI_INTERNALS__?.invoke) return;

  const flags = parseFlags();
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  let askCancelled = false;

  // ---------------------------------------------------------------- callbacks and events
  const callbacks = new Map<number, Callback>();
  const listeners = new Map<string, Set<number>>();
  let nextCallbackId = 1;

  const transformCallback = (fn?: Callback, once = false): number => {
    const id = nextCallbackId++;
    callbacks.set(id, (data) => {
      if (once) callbacks.delete(id);
      fn?.(data);
    });
    return id;
  };

  let tuning: {
    words: { term: string; heardAs: string[] }[];
    secondPass: { provider: string; model: string } | null;
  } = { words: [{ term: 'Swaraloka', heardAs: ['swara loka'] }], secondPass: null };
  let secondPassFor: string | null = null;

  const emit = (event: string, payload?: unknown) => {
    for (const id of listeners.get(event) ?? []) {
      callbacks.get(id)?.({ event, id, payload });
    }
  };

  // ---------------------------------------------------------------- synthetic state
  const templates: Record<string, MockTemplate> = structuredClone(BUILTIN_TEMPLATES);
  const customTemplates = new Set<string>();
  const templateKind = (id: string) => ({ custom: customTemplates.has(id), builtin: id in BUILTIN_TEMPLATES });

  const meetings: MockMeeting[] = [
    makeMeeting('mock-1', 'Weekly product sync', 1 * HOUR, 60, true),
    makeMeeting('mock-2', 'Design review: onboarding flow', 3 * HOUR, 24, false),
    makeMeeting('mock-3', 'Customer call (sample)', 1 * DAY + 2 * HOUR, 18, true),
    makeMeeting('mock-4', 'Sprint planning', 3 * DAY, 40, false),
    makeMeeting('mock-5', 'Quarterly review', 20 * DAY, 12, true),
    makeMeeting('mock-6', 'Empty recording', 45 * DAY, 0, false),
  ];

  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const actionItems: Args[] = [
    { id: 'action-1', meeting_id: 'mock-1', meeting_title: 'Weekly product sync', meeting_date: hoursAgo(1), text: 'Draft the release notes', owner: 'Ana', due: 'Friday', done: false, source: 'summary' },
    { id: 'action-2', meeting_id: 'mock-1', meeting_title: 'Weekly product sync', meeting_date: hoursAgo(1), text: 'Measure transcription speed on older laptops', owner: 'Ben', due: 'Next sync', done: false, source: 'summary' },
    { id: 'action-3', meeting_id: 'mock-1', meeting_title: 'Weekly product sync', meeting_date: hoursAgo(1), text: 'Share the recording with the team', owner: null, due: null, done: true, source: 'summary' },
    { id: 'action-4', meeting_id: 'mock-2', meeting_title: 'Design review: onboarding flow', meeting_date: hoursAgo(3), text: 'Move the design review to Tuesday', owner: null, due: 'Tuesday', done: false, source: 'summary' },
  ];
  let meetingCounter = meetings.length;

  // Privacy: retention, encryption and a small activity log (hashes are placeholders).
  const privacy = {
    deleteMeetingsAfterDays: null as number | null,
    deleteAudioAfterDays: null as number | null,
    encryptMeetings: false,
  };
  const audioDeleted = new Set<string>();
  type MockActivity = { id: number; ts: string; actor: string; action: string; objectId: string | null; details: Args };
  const activity: MockActivity[] = [];
  const logActivity = (actor: string, action: string, objectId: string | null, details: Args, ageMs = 0) => {
    activity.push({ id: activity.length + 1, ts: new Date(Date.now() - ageMs).toISOString(), actor, action, objectId, details });
  };
  logActivity('you', 'model.downloaded', null, { kind: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8' }, 30 * DAY);
  logActivity('you', 'provider.changed', null, { use: 'summaries', provider: 'builtin-ai', model: 'qwen3.5:2b' }, 30 * DAY);
  logActivity('you', 'summary.requested', 'mock-5', { provider: 'builtin-ai', model: 'qwen3.5:2b' }, 20 * DAY);
  logActivity('you', 'key.saved', null, { use: 'summaries', provider: 'openai' }, 2 * DAY);
  logActivity('you', 'summary.requested', 'mock-3', { provider: 'openai', model: 'gpt-5-mini' }, 1 * DAY);
  const ageDays = (m: MockMeeting) => (Date.now() - new Date(m.created_at).getTime()) / DAY;
  const retentionSweep = (a: Args, apply: boolean) => {
    const meetingsDays = (a.deleteMeetingsAfterDays as number | null) ?? null;
    const audioDays = (a.deleteAudioAfterDays as number | null) ?? null;
    let deletedMeetings = 0;
    let recordings = 0;
    for (const m of [...meetings]) {
      if (meetingsDays !== null && ageDays(m) > meetingsDays) {
        deletedMeetings += 1;
        if (apply) {
          meetings.splice(meetings.indexOf(m), 1);
          logActivity('app', 'meeting.deleted', m.id, { reason: 'kept long enough', meetingDate: m.created_at, filesRemoved: 3 });
        }
      } else if (audioDays !== null && ageDays(m) > audioDays && !audioDeleted.has(m.id)) {
        recordings += 1;
        if (apply) {
          audioDeleted.add(m.id);
          logActivity('app', 'recording.deleted', m.id, { reason: 'kept long enough', filesRemoved: 1 });
        }
      }
    }
    return { meetings: deletedMeetings, recordings };
  };
  const findMeeting = (id: string) => meetings.find((m) => m.id === id);

  // Speakers: synthetic people, and the first meeting already has names and unnamed voices.
  const speakerModel = { downloaded: true, downloading: false };
  const people: MockPerson[] = [
    { id: 'me', name: 'Me', knowsVoice: true },
    { id: 'person-ana', name: 'Ana', knowsVoice: true },
  ];
  meetings[0].transcripts.forEach((t, i) => {
    const turn = Math.floor(i / 3) % 4;
    if (turn === 0) t.speaker = 'mic';
    else {
      t.speaker = 'system';
      if (turn === 1) t.speaker_id = 'person-ana';
      else t.speaker_group = turn - 1;
    }
  });
  meetings[1].transcripts.forEach((t, i) => (t.speaker = Math.floor(i / 2) % 2 === 0 ? 'mic' : 'system'));
  const speakerName = (t: MockSegment) => {
    const person = people.find((p) => p.id === (t.speaker_id ?? (t.speaker === 'mic' ? 'me' : undefined)));
    if (person) return person.name;
    if (t.speaker_group !== undefined) return `Speaker ${t.speaker_group}`;
    return t.speaker === 'system' ? 'Others' : undefined;
  };
  const present = (t: MockSegment) => {
    const { speaker: _source, ...rest } = t;
    return { ...rest, speaker_name: speakerName(t) };
  };
  const personNamed = (name: string) => {
    const clean = name.trim().replace(/\s+/g, ' ').slice(0, 60);
    let person = people.find((p) => p.name.toLowerCase() === clean.toLowerCase());
    if (!person) {
      person = { id: `person-${people.length + 1}`, name: clean, knowsVoice: false };
      people.push(person);
    }
    person.knowsVoice = true;
    return person;
  };

  // Sidebar folders (same rules as database/repositories/folder.rs, without the depth limit).
  type MockFolder = { id: string; name: string; parent_id: string | null; created_at: string };
  const folders: MockFolder[] = [
    { id: 'folder-work', name: 'Work', parent_id: null, created_at: new Date().toISOString() },
    { id: 'folder-clients', name: 'Clients', parent_id: 'folder-work', created_at: new Date().toISOString() },
  ];
  findMeeting('mock-3')!.folder_id = 'folder-clients';
  findMeeting('mock-4')!.folder_id = 'folder-work';
  let folderCounter = folders.length;
  const findFolder = (id: unknown) => {
    const folder = folders.find((f) => f.id === id);
    if (!folder) throw 'That folder no longer exists.';
    return folder;
  };
  const folderName = (name: unknown) => {
    const clean = String(name ?? '').trim();
    if (!clean) throw 'Add a name.';
    if (clean.length > 80) throw 'Use a name of up to 80 characters.';
    return clean;
  };
  const isInside = (folderId: string, candidate: string | null) => {
    for (let c = candidate; c; c = folders.find((f) => f.id === c)?.parent_id ?? null) if (c === folderId) return true;
    return false;
  };

  let onboardingCompleted = !flags.onboarding;
  const store = new Map<string, unknown>([['show_recording_notification', true]]);

  let modelConfig: Args = {
    provider: 'builtin-ai',
    model: 'gemma3:1b',
    whisperModel: 'large-v3-turbo',
    apiKey: null,
    ollamaEndpoint: null,
  };
  const savedKeys = new Set<string>();
  const uiPreferences = new Map<string, boolean>();
  let transcriptConfig: Args = { provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8', apiKey: null };
  let customOpenAI: Args | null = null;
  let audioBackend = 'coreaudio';
  let recordingPreferences: Args = {
    save_folder: '/mock/recordings',
    auto_save: true,
    file_format: 'mp4',
    device_selection_version: [1, 1],
    preferred_mic_device: null,
    preferred_system_device: null,
    detect_meetings: true,
  };
  let notificationSettings: Args = {
    recording_notifications: true,
    time_based_reminders: false,
    meeting_reminders: false,
    respect_do_not_disturb: true,
    notification_sound: false,
    system_permission_granted: true,
    consent_given: true,
    manual_dnd_mode: false,
    notification_preferences: {
      show_recording_started: true,
      show_recording_stopped: true,
      show_recording_paused: false,
      show_recording_resumed: false,
      show_transcription_complete: false,
      show_meeting_reminders: false,
      show_system_errors: true,
      meeting_reminder_minutes: [],
    },
  };

  const parakeetModels: Args[] = [
    { name: 'parakeet-tdt-0.6b-v3-int8', path: '', size_mb: 670, quantization: 'Int8', speed: 'Ultra Fast', status: flags.onboarding ? 'Missing' : 'Available', description: 'Recommended. Fast and accurate.' },
    { name: 'parakeet-tdt-0.6b-v3-fp32', path: '', size_mb: 2554, quantization: 'FP32', speed: 'Fast', status: 'Missing', description: 'Full precision.' },
  ];
  const whisperModels: Args[] = [
    { name: 'tiny', path: '', size_mb: 39, accuracy: 'Decent', speed: 'Very Fast', status: 'Missing', description: 'Smallest model.' },
    { name: 'small', path: '', size_mb: 466, accuracy: 'Good', speed: 'Medium', status: 'Missing', description: 'Balanced.' },
    { name: 'large-v3-turbo', path: '', size_mb: 1549, accuracy: 'High', speed: 'Medium', status: 'Available', description: 'High accuracy.' },
    { name: 'medium-q5_0', path: '', size_mb: 514, accuracy: 'High', speed: 'Medium', status: 'Missing', description: 'Quantized.' },
  ];
  const builtinModels: Args[] = [
    { name: 'gemma3:1b', display_name: 'Gemma 3 1B (Fast)', status: { type: flags.onboarding ? 'not_downloaded' : 'available' }, path: '', size_mb: 806, context_size: 32768, description: 'Small and fast.', gguf_file: 'gemma3-1b.gguf' },
    { name: 'gemma4:e4b', display_name: 'Gemma 4 E4B', status: { type: 'not_downloaded' }, path: '', size_mb: 4747, context_size: 32768, description: 'Gemma 4 model for detailed summaries.', gguf_file: 'gemma-4-E4B-it-Q4_K_M.gguf' },
    { name: 'gemma4:e2b', display_name: 'Gemma 4 E2B', status: { type: 'not_downloaded' }, path: '', size_mb: 2963, context_size: 32768, description: 'Smaller Gemma 4 model.', gguf_file: 'gemma-4-E2B-it-Q4_K_M.gguf' },
    { name: 'gemma3:4b', display_name: 'Gemma 3 4B (Balanced)', status: { type: 'not_downloaded' }, path: '', size_mb: 2490, context_size: 32768, description: 'Better summaries, slower.', gguf_file: 'gemma3-4b.gguf' },
  ];
  const ollamaModels: Args[] = [
    { name: 'llama3.2:latest', id: 'mock-a', size: '2.0 GB', modified: '2 weeks ago' },
    { name: 'gemma3:1b', id: 'mock-b', size: '815 MB', modified: '1 month ago' },
  ];

  // ---------------------------------------------------------------- simulated downloads
  function simulateDownload(totalMb: number, onTick: (progress: number, downloadedMb: number) => void, ms = 5000) {
    return new Promise<void>((resolve) => {
      const steps = 20;
      let step = 0;
      const timer = setInterval(() => {
        step += 1;
        const progress = Math.min(100, Math.round((step / steps) * 100));
        onTick(progress, Math.round((totalMb * progress) / 100));
        if (step >= steps) {
          clearInterval(timer);
          resolve();
        }
      }, ms / steps);
    });
  }

  // ---------------------------------------------------------------- recording simulation
  // Moments marked in the live mock recording, in seconds.
  let mockMarks: number[] = [];
  const rec = {
    active: false,
    paused: false,
    seconds: 0,
    seq: 0,
    title: null as string | null,
    segments: [] as MockSegment[],
    clock: null as ReturnType<typeof setInterval> | null,
    speech: null as ReturnType<typeof setInterval> | null,
  };

  function speak() {
    if (!rec.active || rec.paused) return;
    rec.seq += 1;
    const start = Math.max(0, rec.seconds - 3);
    const segment: MockSegment = {
      id: `live-${rec.seq}`,
      text: SENTENCES[(rec.seq - 1) % SENTENCES.length],
      timestamp: new Date().toISOString(),
      audio_start_time: start,
      audio_end_time: rec.seconds,
      duration: rec.seconds - start,
      confidence: 0.6 + ((rec.seq * 13) % 40) / 100,
      speaker: Math.floor((rec.seq - 1) / 2) % 2 === 0 ? 'mic' : 'system',
    };
    rec.segments.push(segment);
    emit('transcript-update', {
      text: segment.text,
      timestamp: segment.timestamp,
      source: 'Audio',
      sequence_id: rec.seq,
      chunk_start_time: start,
      is_partial: false,
      confidence: segment.confidence,
      audio_start_time: segment.audio_start_time,
      audio_end_time: segment.audio_end_time,
      duration: segment.duration,
      speaker: segment.speaker,
    });
  }

  function beginRecording(title: string | null) {
    rec.active = true;
    rec.paused = false;
    rec.seconds = 0;
    rec.seq = 0;
    rec.segments = [];
    rec.title = title || 'Meeting (mock)';
    rec.clock = setInterval(() => {
      if (!rec.paused) rec.seconds += 1;
    }, 1000);
    rec.speech = setInterval(speak, 2500);
  }

  function endRecording() {
    rec.active = false;
    rec.paused = false;
    if (rec.clock) clearInterval(rec.clock);
    if (rec.speech) clearInterval(rec.speech);
    rec.clock = rec.speech = null;
  }

  if (flags.recording && onboardingCompleted) {
    beginRecording('Product sync (sample)');
    rec.seconds = 42;
    setTimeout(() => emit('recording-started', { message: 'Recording started', devices: ['Mock Microphone', 'Mock System Audio'], workers: 1 }), 300);
  }

  // ---------------------------------------------------------------- command handlers
  const summaryResponse = (m: MockMeeting) => ({
    status: m.summary.status,
    meetingName: m.title,
    meeting_id: m.id,
    start: m.summary.start,
    end: m.summary.status === 'completed' ? m.summary.start : null,
    data: m.summary.data,
    error: m.summary.error,
  });

  const webhooks: Args[] = [];
  const mockAccounts = [
    {
      provider: 'google',
      connected: true,
      email: 'someone@example.com',
      has_client: true,
      custom_client: true,
      client_id: 'mock.apps.googleusercontent.com',
    },
    { provider: 'microsoft', connected: false, email: null, has_client: false, custom_client: false, client_id: null },
  ];

  const handlers: Record<string, (args: Args) => unknown> = {
    // Event plugin
    'plugin:event|listen': ({ event, handler }) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
      return handler;
    },
    'plugin:event|unlisten': ({ event, eventId }) => {
      listeners.get(event)?.delete(eventId);
      return null;
    },
    'plugin:event|emit': ({ event, payload }) => {
      emit(event, payload);
      return null;
    },
    'plugin:event|emit_to': ({ event, payload }) => {
      emit(event, payload);
      return null;
    },

    // Core plugins
    'plugin:app|version': () => '0.5.0-mock',
    'plugin:app|name': () => 'Swaraloka',
    'plugin:app|tauri_version': () => '2.0.0',
    'plugin:path|resolve_directory': () => '/mock/app-data',
    'plugin:store|load': () => 1,
    'plugin:store|get_store': () => 1,
    'plugin:store|get': ({ key }) => [store.get(key) ?? null, store.has(key)],
    'plugin:store|set': ({ key, value }) => {
      store.set(key, value);
      return null;
    },
    'plugin:store|save': () => null,

    // Onboarding and database
    get_onboarding_status: () =>
      onboardingCompleted
        ? {
            version: '1.0',
            completed: true,
            current_step: 4,
            model_status: { parakeet: 'downloaded', summary: 'downloaded', selected_summary_model: 'gemma3:1b' },
            last_updated: new Date().toISOString(),
          }
        : null,
    save_onboarding_status_cmd: () => null,
    complete_onboarding: async () => {
      await sleep(600);
      onboardingCompleted = true;
      // A reload would lose the ?onboarding flag only if it is removed from the URL.
      const url = new URL(window.location.href);
      url.searchParams.delete('onboarding');
      window.history.replaceState(window.history.state, '', url);
      return null;
    },
    check_first_launch: () => flags.onboarding,
    check_homebrew_database: () => null,
    check_default_legacy_database: () => null,
    initialize_fresh_database: () => null,
    import_and_initialize_database: () => null,
    trigger_microphone_permission: async () => {
      await sleep(400);
      return true;
    },
    trigger_system_audio_permission_command: async () => {
      await sleep(400);
      return true;
    },
    open_system_settings: () => null,

    // Meetings
    api_get_meetings: () =>
      [...meetings]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((m) => ({
          id: m.id,
          title: m.title,
          created_at: m.created_at,
          folder_id: m.folder_id ?? null,
          duration_seconds: m.transcripts.length ? Math.max(...m.transcripts.map((t) => t.audio_end_time)) : null,
        })),
    api_list_folders: () => folders.map((f) => ({ ...f })),
    api_create_folder: ({ name, parentId }) => {
      if (parentId) findFolder(parentId);
      const folder = {
        id: `folder-${++folderCounter}`,
        name: folderName(name),
        parent_id: (parentId as string) ?? null,
        created_at: new Date().toISOString(),
      };
      folders.push(folder);
      return { ...folder };
    },
    api_rename_folder: ({ folderId, name }) => {
      findFolder(folderId).name = folderName(name);
      return null;
    },
    api_move_folder: ({ folderId, parentId }) => {
      const folder = findFolder(folderId);
      if (parentId) findFolder(parentId);
      if (isInside(folder.id, (parentId as string) ?? null)) throw "A folder can't go inside itself or one of its own folders.";
      folder.parent_id = (parentId as string) ?? null;
      return null;
    },
    api_delete_folder: ({ folderId }) => {
      const folder = findFolder(folderId);
      for (const f of folders) if (f.parent_id === folder.id) f.parent_id = folder.parent_id;
      for (const m of meetings) if (m.folder_id === folder.id) m.folder_id = folder.parent_id;
      folders.splice(folders.indexOf(folder), 1);
      return null;
    },
    // Accounts: Google connected with a synthetic address, Microsoft not set up.
    api_accounts_status: () => mockAccounts.map((a) => ({ ...a })),
    api_accounts_set_client: ({ provider, clientId }) => {
      const account = mockAccounts.find((a) => a.provider === provider)!;
      const id = String(clientId ?? '').trim();
      Object.assign(account, {
        client_id: id || null,
        custom_client: Boolean(id),
        has_client: Boolean(id),
        connected: false,
        email: null,
      });
      return { ...account };
    },
    api_accounts_connect: async ({ provider }) => {
      await new Promise((r) => setTimeout(r, 1200));
      const account = mockAccounts.find((a) => a.provider === provider)!;
      Object.assign(account, { connected: true, email: `someone@example.${provider === 'google' ? 'com' : 'org'}` });
      return { ...account };
    },
    api_accounts_cancel_connect: () => null,
    api_accounts_disconnect: ({ provider }) => {
      const account = mockAccounts.find((a) => a.provider === provider)!;
      Object.assign(account, { connected: false, email: null });
      return { ...account };
    },
    api_calendar_events: ({ start, end }) => {
      if (!mockAccounts.some((a) => a.connected)) return { events: [], problems: [] };
      const from = new Date(start as string);
      const to = new Date(end as string);
      const events = [];
      for (let d = new Date(from); d < to; d.setDate(d.getDate() + 1)) {
        const day = d.getDay();
        if (day === 0 || day === 6) continue;
        const at = (h: number, m = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).toISOString();
        const key = d.toISOString().slice(0, 10);
        events.push({
          provider: 'google',
          id: `standup-${key}`,
          title: 'Team standup',
          start: at(9),
          end: at(9, 15),
          all_day: false,
          location: null,
          url: 'https://calendar.google.com/calendar/event?eid=mock',
        });
        if (day === 2) {
          events.push({
            provider: 'google',
            id: `review-${key}`,
            title: 'Design review',
            start: at(14),
            end: at(15),
            all_day: false,
            location: 'Room 2',
            url: null,
          });
        }
      }
      return { events, problems: [] };
    },
    api_send_to_google_doc: () => ({ url: 'https://docs.google.com/document/d/mock/edit' }),
    api_send_to_google_sheet: () => ({ url: 'https://docs.google.com/spreadsheets/d/mock/edit' }),
    api_open_web_link: () => null,
    api_move_meetings: ({ meetingIds, folderId }) => {
      if (folderId) findFolder(folderId);
      let moved = 0;
      for (const id of (meetingIds as string[]) ?? []) {
        const m = findMeeting(id);
        if (m) {
          m.folder_id = (folderId as string) ?? null;
          moved++;
        }
      }
      return moved;
    },
    api_search_transcripts: ({ query }) => {
      // Every word must appear somewhere in the meeting, as in the native search.
      const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return [];
      return meetings.flatMap((m) => {
        const texts = [m.title, ...m.transcripts.map((t) => t.text)].map((t) => t.toLowerCase());
        if (!words.every((w) => texts.some((t) => t.includes(w)))) return [];
        const hit = m.transcripts.find((t) => words.some((w) => t.text.toLowerCase().includes(w)));
        return [
          hit
            ? { id: m.id, title: m.title, matchContext: hit.text, timestamp: hit.timestamp, source: 'transcript' }
            : { id: m.id, title: m.title, matchContext: '', timestamp: '', source: 'title' },
        ];
      });
    },
    // Ask: a synthetic answer citing the first passages that share a word with the question.
    api_ask_meetings: async ({ question }) => {
      const filler = new Set(['about', 'what', 'when', 'where', 'which', 'with', 'that', 'this', 'there', 'news']);
      const words = String(question ?? '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 3 && !filler.has(w));
      askCancelled = false;
      const sources = meetings
        .flatMap((m) =>
          m.transcripts
            .filter((t) => words.some((w) => t.text.toLowerCase().includes(w)))
            .slice(0, 1)
            .map((t) => ({ m, t })),
        )
        .slice(0, 3)
        .map(({ m, t }, i) => ({
          number: i + 1,
          cited: i < 2,
          meetingId: m.id,
          meetingTitle: m.title,
          meetingDate: m.created_at,
          kind: 'transcript',
          atSeconds: t.audio_start_time,
          text: t.text,
        }));
      await sleep(1200);
      if (askCancelled) throw 'Stopped.';
      if (sources.length === 0) return { answer: '', sources: [] };
      const answer =
        sources.length > 1
          ? `It came up in two meetings [1][2]. In "${sources[0].meetingTitle}" the team agreed on next steps [1], and "${sources[1].meetingTitle}" followed up on it [2].`
          : `It came up in "${sources[0].meetingTitle}" [1].`;
      return { answer, sources };
    },
    api_ask_cancel: () => {
      askCancelled = true;
      return null;
    },
    api_get_meeting: ({ meetingId }) => {
      const m = findMeeting(meetingId);
      if (!m) throw 'Meeting not found';
      return {
        id: m.id,
        title: m.title,
        created_at: m.created_at,
        updated_at: m.created_at,
        transcripts: m.transcripts.map(present),
      };
    },
    api_get_meeting_metadata: ({ meetingId }) => {
      const m = findMeeting(meetingId);
      if (!m) throw 'Meeting not found';
      return { id: m.id, title: m.title, created_at: m.created_at, updated_at: m.created_at, folder_path: m.folder_path };
    },
    api_get_meeting_transcripts: ({ meetingId, limit = 100, offset = 0 }) => {
      const all = findMeeting(meetingId)?.transcripts ?? [];
      return {
        transcripts: all.slice(offset, offset + limit).map(present),
        total_count: all.length,
        has_more: offset + limit < all.length,
      };
    },
    api_save_meeting_title: ({ meetingId, title }) => {
      const m = findMeeting(meetingId);
      if (m) m.title = title;
      return { message: 'Meeting title saved' };
    },
    api_delete_meeting: ({ meetingId }) => {
      const index = meetings.findIndex((m) => m.id === meetingId);
      if (index === -1) throw 'Meeting not found';
      const [gone] = meetings.splice(index, 1);
      logActivity('you', 'meeting.deleted', gone.id, { reason: 'deleted', meetingDate: gone.created_at, filesRemoved: 3 });
      return { status: 'success', message: 'Meeting deleted' };
    },
    api_save_transcript: ({ meetingTitle, transcripts }) => {
      meetingCounter += 1;
      const id = `mock-${meetingCounter}`;
      const meeting = makeMeeting(id, meetingTitle || 'Meeting (mock)', 0, 0, false);
      meeting.transcripts = (transcripts as MockSegment[] | undefined)?.length ? (transcripts as MockSegment[]) : rec.segments;
      meetings.unshift(meeting);
      return { status: 'success', message: 'Transcript saved', meeting_id: id };
    },
    open_meeting_folder: () => null,

    // Speakers
    speakers_model_status: () => ({ ...speakerModel, sizeBytes: 26_534_127 }),
    speakers_download_model: async () => {
      speakerModel.downloading = true;
      await simulateDownload(26.5, (progress) =>
        emit('speaker-model-progress', { downloaded: Math.round(265_341.27 * progress), total: 26_534_127 }),
      );
      speakerModel.downloading = false;
      speakerModel.downloaded = true;
      return null;
    },
    speakers_delete_model: () => {
      speakerModel.downloaded = false;
      return null;
    },
    api_find_speakers: async ({ meetingId }) => {
      const m = findMeeting(meetingId);
      if (!m) throw 'Meeting not found';
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const unnamed = m.transcripts.filter((t) => !t.speaker_id && t.speaker !== 'mic');
      unnamed.forEach((t, i) => (t.speaker_group = (Math.floor(i / 3) % 2) + 1));
      emit('speakers-updated', { meetingId });
      return { lines: unnamed.length, speakers: unnamed.length ? Math.min(2, unnamed.length) : 0, recognised: 0 };
    },
    api_list_people: () =>
      people.map((p) => ({
        ...p,
        lines: meetings
          .flatMap((m) => m.transcripts)
          .filter((t) => (t.speaker_id ?? (t.speaker === 'mic' ? 'me' : undefined)) === p.id).length,
      })),
    api_name_speaker: ({ meetingId, group, personId, transcriptId, name }) => {
      const m = findMeeting(meetingId);
      if (!m) throw 'Meeting not found';
      const targets = m.transcripts.filter((t) =>
        group != null
          ? t.speaker_group === group && !t.speaker_id
          : personId != null
            ? t.speaker_id === personId
            : t.id === transcriptId,
      );
      const person = String(name ?? '').trim() ? personNamed(String(name)) : null;
      if (!person && group != null) throw 'Type a name.';
      targets.forEach((t) => {
        t.speaker_id = person?.id;
        t.speaker_group = undefined;
      });
      emit('speakers-updated', { meetingId });
      return null;
    },
    api_rename_person: ({ id, name }) => {
      const clean = String(name).trim();
      if (people.some((p) => p.id !== id && p.name.toLowerCase() === clean.toLowerCase())) {
        throw `Someone is already called ${clean}.`;
      }
      const person = people.find((p) => p.id === id);
      if (person && clean) person.name = clean;
      return null;
    },
    api_delete_person: ({ id }) => {
      if (id === 'me') {
        people[0].knowsVoice = false;
        return null;
      }
      meetings.forEach((m) => m.transcripts.forEach((t) => t.speaker_id === id && (t.speaker_id = undefined)));
      people.splice(
        people.findIndex((p) => p.id === id),
        1,
      );
      return null;
    },
    // Export: no save dialog in the browser. Nothing is written; the Markdown is logged.
    api_export_meeting: ({ title, markdown, format }) => {
      console.info('[mock] export', format, markdown);
      return `/Users/you/Documents/${String(title || 'Meeting')}.${format === 'docx' ? 'docx' : 'md'}`;
    },
    api_print_window: () => {
      window.print();
      return null;
    },
    // Action items
    api_list_action_items: ({ status, meetingId }) =>
      actionItems
        .filter((i) => (status === 'all' ? true : i.done === (status === 'done')))
        .filter((i) => !meetingId || i.meeting_id === meetingId)
        .map((i) => ({ ...i })),
    api_add_action_item: ({ meetingId, text, owner, due }) => {
      const item = {
        id: `action-${Date.now()}`,
        meeting_id: (meetingId as string | null) ?? null,
        meeting_title: null,
        meeting_date: null,
        text: String(text),
        owner: (owner as string | null) ?? null,
        due: (due as string | null) ?? null,
        done: false,
        source: 'manual',
      };
      actionItems.unshift(item);
      return { ...item };
    },
    api_set_action_item_done: ({ id, done }) => {
      const item = actionItems.find((i) => i.id === id);
      if (!item) throw 'That action item no longer exists';
      item.done = Boolean(done);
      return { ...item };
    },
    api_edit_action_item: ({ id, text, owner, due }) => {
      const item = actionItems.find((i) => i.id === id);
      if (!item) throw 'That action item no longer exists';
      Object.assign(item, { text, owner: owner ?? null, due: due ?? null });
      return { ...item };
    },
    api_delete_action_item: ({ id }) => {
      const index = actionItems.findIndex((i) => i.id === id);
      if (index >= 0) actionItems.splice(index, 1);
      return null;
    },
    // Webhooks
    api_list_webhooks: () => webhooks.map(({ secret: _secret, ...hook }) => ({ ...hook })),
    api_add_webhook: ({ url, includeSummary }) => {
      if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)/.test(String(url))) throw 'Use an https:// address. http:// is only allowed for localhost';
      const hook = {
        id: `hook-${Date.now()}`,
        url: String(url),
        secret: 'whsec_' + '0123456789abcdef'.repeat(4),
        enabled: true,
        include_summary: Boolean(includeSummary),
        created_at: new Date().toISOString(),
        last_status: null,
        last_attempt_at: null,
      };
      webhooks.push(hook);
      const { secret, ...webhook } = hook;
      return { webhook, secret };
    },
    api_update_webhook: ({ id, enabled, includeSummary }) => {
      const hook = webhooks.find((h) => h.id === id);
      if (!hook) throw 'That webhook no longer exists';
      Object.assign(hook, { enabled, include_summary: includeSummary });
      return { ...hook, secret: undefined };
    },
    api_delete_webhook: ({ id }) => {
      const index = webhooks.findIndex((h) => h.id === id);
      if (index >= 0) webhooks.splice(index, 1);
      return null;
    },
    api_get_webhook_secret: ({ id }) => webhooks.find((h) => h.id === id)?.secret,
    api_test_webhook: async ({ id }) => {
      const hook = webhooks.find((h) => h.id === id);
      if (!hook) throw 'That webhook no longer exists';
      await sleep(300);
      // The mock sends nothing: addresses containing "fail" pretend the server was unreachable.
      const ok = !hook.url.includes('fail');
      Object.assign(hook, { last_status: ok ? '200' : "Couldn't connect", last_attempt_at: new Date().toISOString() });
      if (!ok) throw "Couldn't connect";
      return 200;
    },
    open_external_url: () => null,
    open_recordings_folder: () => null,
    open_database_folder: () => null,
    open_models_folder: () => null,
    open_parakeet_models_folder: () => null,

    // Summaries
    api_list_templates: () =>
      Object.entries(templates).map(([id, t]) => ({ id, name: t.name, description: t.description, ...templateKind(id) })),
    api_get_template: ({ templateId }) => {
      const t = templates[String(templateId)];
      if (!t) throw `Template '${templateId}' not found`;
      return { id: templateId, ...structuredClone(t), ...templateKind(String(templateId)) };
    },
    api_save_template: ({ templateId, template }) => {
      const t = template as MockTemplate;
      const base = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'template';
      let id = templateId ? String(templateId) : base;
      if (!templateId) for (let n = 2; templates[id]; n++) id = `${base}_${n}`;
      templates[id] = structuredClone(t);
      customTemplates.add(id);
      return { id, name: t.name, description: t.description, ...templateKind(id) };
    },
    api_delete_template: ({ templateId }) => {
      const id = String(templateId);
      if (!customTemplates.has(id)) throw 'Only templates you made or edited can be deleted';
      customTemplates.delete(id);
      if (BUILTIN_TEMPLATES[id]) templates[id] = structuredClone(BUILTIN_TEMPLATES[id]);
      else delete templates[id];
      return null;
    },
    api_get_summary: ({ meetingId }) => {
      const m = findMeeting(meetingId);
      if (!m) return { status: 'idle', meetingName: null, meeting_id: meetingId, start: null, end: null, data: null, error: null };
      return summaryResponse(m);
    },
    api_process_transcript: ({ meetingId }) => {
      const m = findMeeting(meetingId);
      if (!m) throw 'Meeting not found';
      const processId = new Date().toISOString();
      if (m.summary.timer) clearTimeout(m.summary.timer);
      m.summary = { status: 'processing', start: processId, data: null, error: null };
      m.summary.timer = setTimeout(() => {
        if (m.summary.start !== processId || m.summary.status !== 'processing') return;
        m.summary = { status: 'completed', start: processId, data: { markdown: SUMMARY_MARKDOWN }, error: null };
      }, 4000);
      return { message: 'Summary generation started', process_id: processId };
    },
    api_cancel_summary: ({ meetingId }) => {
      const m = findMeeting(meetingId);
      if (m) {
        if (m.summary.timer) clearTimeout(m.summary.timer);
        m.summary = { ...m.summary, status: 'cancelled', timer: undefined };
      }
      return { cancelled: true, message: 'Cancelled', meeting_id: meetingId };
    },
    api_save_meeting_summary: ({ meetingId, summary }) => {
      const m = findMeeting(meetingId);
      if (m) m.summary = { status: 'completed', start: m.summary.start ?? new Date().toISOString(), data: summary, error: null };
      return { message: 'Summary saved' };
    },
    api_get_meeting_summary_language: ({ meetingId }) => ({ language: findMeeting(meetingId)?.summaryLanguage ?? null, storage: 'metadata' }),
    api_save_meeting_summary_language: ({ meetingId, summaryLanguage }) => {
      const m = findMeeting(meetingId);
      if (m) m.summaryLanguage = summaryLanguage ?? null;
      return { language: summaryLanguage ?? null, storage: 'metadata' };
    },
    api_get_meeting_detected_summary_language: () => ({ language: 'en', storage: 'metadata' }),
    api_save_meeting_detected_summary_language: ({ detectedSummaryLanguage }) => ({ language: detectedSummaryLanguage ?? null, storage: 'metadata' }),
    api_detect_transcript_summary_language: () => ({ language: 'en', reason: 'detected' }),

    // Model and provider configuration
    // Like the app, keys are kept apart and never returned: only whether one is saved.
    api_get_model_config: () => ({ ...modelConfig, apiKey: null, hasApiKey: savedKeys.has(`summary.${modelConfig.provider}`) }),
    api_save_model_config: (args) => {
      const { apiKey, ...rest } = args;
      if (typeof apiKey === 'string' && apiKey.trim()) savedKeys.add(`summary.${rest.provider}`);
      modelConfig = { ...rest };
      return { status: 'success', message: 'Saved' };
    },
    api_has_api_key: ({ provider }) => savedKeys.has(`summary.${provider}`),
    ui_preference_get: ({ key }) => uiPreferences.get(key) ?? null,
    ui_preference_set: ({ key, value }) => {
      uiPreferences.set(key, value);
    },
    api_get_transcript_config: () => ({ ...transcriptConfig, apiKey: null, hasApiKey: savedKeys.has(`transcript.${transcriptConfig.provider}`) }),
    api_save_transcript_config: (args) => {
      const { apiKey, ...rest } = args;
      if (typeof apiKey === 'string' && apiKey.trim()) savedKeys.add(`transcript.${rest.provider}`);
      transcriptConfig = { ...rest };
      return { status: 'success', message: 'Saved' };
    },
    api_has_transcript_api_key: ({ provider }) => savedKeys.has(`transcript.${provider}`),
    api_get_custom_openai_config: () =>
      customOpenAI ? { ...customOpenAI, apiKey: null, hasApiKey: savedKeys.has('summary.custom-openai') } : null,
    api_save_custom_openai_config: (args) => {
      const { apiKey, removeApiKey, ...rest } = args;
      if (typeof apiKey === 'string' && apiKey.trim()) savedKeys.add('summary.custom-openai');
      else if (removeApiKey) savedKeys.delete('summary.custom-openai');
      customOpenAI = { ...rest };
      return { status: 'success', message: 'Saved' };
    },
    api_test_custom_openai_connection: async () => {
      await sleep(500);
      return { status: 'success', message: 'Connection works (mock)', http_status: 200 };
    },
    get_ollama_models: () => ollamaModels,
    pull_ollama_model: async ({ modelName }) => {
      await simulateDownload(1000, (progress) => emit('ollama-model-download-progress', { modelName, progress }));
      ollamaModels.push({ name: modelName, id: `mock-${ollamaModels.length}`, size: '1.0 GB', modified: 'just now' });
      emit('ollama-model-download-complete', { modelName });
      return null;
    },
    delete_ollama_model: ({ modelName }) => {
      const index = ollamaModels.findIndex((m) => m.name === modelName);
      if (index !== -1) ollamaModels.splice(index, 1);
      return null;
    },
    get_openai_models: () => [{ id: 'mock-openai-model' }],
    get_anthropic_models: () => [{ id: 'mock-anthropic-model', display_name: 'Mock model' }],
    get_groq_models: () => [{ id: 'mock-groq-model', owned_by: null }],
    get_openrouter_models: () => [{ id: 'mock/openrouter-model', name: 'Mock model', context_length: 32768, prompt_price: null, completion_price: null }],

    // Built-in summary models
    builtin_ai_list_models: () => builtinModels,
    builtin_ai_get_recommended_model: () => 'gemma3:1b',
    builtin_ai_is_model_ready: ({ modelName }) => builtinModels.some((m) => m.name === modelName && m.status.type === 'available'),
    builtin_ai_download_model: async ({ modelName }) => {
      const model = builtinModels.find((m) => m.name === modelName);
      if (!model) throw 'Unknown model';
      await simulateDownload(model.size_mb, (progress, downloaded_mb) => {
        model.status = { type: 'downloading', progress };
        emit('builtin-ai-download-progress', {
          model: modelName,
          progress,
          downloaded_mb,
          total_mb: model.size_mb,
          speed_mbps: 42,
          status: 'downloading',
        });
      }, 6000);
      // Like the app: mark the model ready first, then report the download as finished.
      model.status = { type: 'available' };
      emit('builtin-ai-download-progress', { model: modelName, progress: 100, status: 'completed' });
      return null;
    },
    builtin_ai_cancel_download: ({ modelName }) => {
      emit('builtin-ai-download-progress', { model: modelName, progress: 0, status: 'cancelled' });
      return null;
    },
    builtin_ai_delete_model: ({ modelName }) => {
      const model = builtinModels.find((m) => m.name === modelName);
      if (model) model.status = { type: 'not_downloaded' };
      return null;
    },

    // Parakeet
    parakeet_init: () => null,
    parakeet_has_available_models: () => parakeetModels.some((m) => m.status === 'Available'),
    parakeet_get_available_models: () => parakeetModels,
    parakeet_download_model: async ({ modelName }) => {
      const model = parakeetModels.find((m) => m.name === modelName);
      if (!model) throw 'Unknown model';
      await simulateDownload(model.size_mb, (progress, downloaded_mb) => {
        model.status = { Downloading: { progress } };
        emit('parakeet-model-download-progress', {
          modelName,
          progress,
          downloaded_bytes: downloaded_mb * 1_048_576,
          total_bytes: model.size_mb * 1_048_576,
          downloaded_mb,
          total_mb: model.size_mb,
          speed_mbps: 38,
          status: progress >= 100 ? 'completed' : 'downloading',
        });
      });
      model.status = 'Available';
      emit('parakeet-model-download-complete', { modelName });
      return null;
    },
    parakeet_retry_download: (args) => handlers.parakeet_download_model(args),
    parakeet_cancel_download: () => 'cancelled',
    parakeet_delete_corrupted_model: () => 'deleted',

    // Whisper
    whisper_init: () => null,
    whisper_has_available_models: () => whisperModels.some((m) => m.status === 'Available'),
    whisper_get_available_models: () => whisperModels,
    whisper_get_models_directory: () => '/mock/app-data/models',
    whisper_download_model: async ({ modelName }) => {
      const model = whisperModels.find((m) => m.name === modelName);
      if (!model) throw 'Unknown model';
      await simulateDownload(model.size_mb, (progress) => {
        model.status = { Downloading: { progress } };
        emit('model-download-progress', { modelName, progress });
      });
      model.status = 'Available';
      emit('model-download-complete', { modelName });
      return null;
    },
    whisper_cancel_download: () => 'cancelled',
    whisper_delete_corrupted_model: () => 'deleted',

    // Devices, folders, preferences
    get_audio_devices: () => [
      { name: 'Mock Microphone', device_type: 'Input', is_default: true },
      { name: 'Mock USB Headset', device_type: 'Input', is_default: false },
      { name: 'Mock System Audio', device_type: 'Output', is_default: true },
    ],
    get_audio_backend_info: () => [
      { id: 'coreaudio', name: 'Core Audio', description: 'Captures system audio with a Core Audio process tap.' },
      { id: 'screencapturekit', name: 'ScreenCaptureKit', description: 'Captures system audio through ScreenCaptureKit.' },
    ],
    get_current_audio_backend: () => audioBackend,
    set_audio_backend: ({ backend }) => {
      audioBackend = backend;
      return null;
    },
    get_recording_preferences: () => recordingPreferences,
    set_recording_preferences: ({ preferences }) => {
      recordingPreferences = { ...preferences };
      return null;
    },
    get_default_recordings_folder_path: () => '/mock/recordings',
    get_database_directory: () => '/mock/app-data',
    set_language_preference: () => null,
    get_notification_settings: () => notificationSettings,
    set_notification_settings: ({ settings }) => {
      notificationSettings = { ...settings };
      return null;
    },

    // Recording lifecycle
    is_recording: () => rec.active,
    get_recording_state: () => ({
      is_recording: rec.active,
      is_paused: rec.paused,
      is_active: rec.active && !rec.paused,
      recording_duration: rec.active ? rec.seconds : null,
      active_duration: rec.active ? rec.seconds : null,
      total_pause_duration: 0,
      current_pause_duration: null,
    }),
    get_recording_meeting_name: () => (rec.active ? rec.title : null),
    get_meeting_folder_path: () => (rec.active ? '/mock/recordings/live' : null),
    get_transcript_history: () =>
      rec.segments.map((s, i) => ({
        id: s.id,
        text: s.text,
        audio_start_time: s.audio_start_time,
        audio_end_time: s.audio_end_time,
        duration: s.duration,
        display_time: s.timestamp,
        confidence: s.confidence,
        sequence_id: i + 1,
        speaker: s.speaker,
      })),
    get_transcription_status: () => ({ chunks_in_queue: 0, is_processing: false, last_activity_ms: 0 }),
    start_recording_with_devices_and_meeting: async ({ meetingName }) => {
      if (rec.active) throw 'Recording already in progress';
      emit('recording-starting', { message: 'Starting recording' });
      await sleep(500);
      mockMarks = [];
      beginRecording(meetingName ?? null);
      emit('recording-started', { message: 'Recording started', devices: ['Mock Microphone', 'Mock System Audio'], workers: 1 });
      return null;
    },
    pause_recording: () => {
      rec.paused = true;
      emit('recording-paused', { message: 'Recording paused' });
      return null;
    },
    resume_recording: () => {
      rec.paused = false;
      emit('recording-resumed', { message: 'Recording resumed' });
      return null;
    },
    stop_recording: async () => {
      if (!rec.active) throw 'No recording in progress';
      const stages: Array<[string, number]> = [
        ['stopping_audio', 20],
        ['processing_transcripts', 40],
        ['unloading_model', 70],
        ['finalizing', 90],
        ['complete', 100],
      ];
      if (rec.speech) clearInterval(rec.speech);
      for (const [stage, progress] of stages) {
        emit('recording-shutdown-progress', { stage, message: stage.replace(/_/g, ' '), progress });
        await sleep(300);
      }
      const name = rec.title;
      endRecording();
      emit('recording-stopped', { message: 'Recording stopped', folder_path: '/mock/recordings/live', meeting_name: name });
      return 'stopped';
    },

    // Crash recovery
    has_audio_checkpoints: () => false,
    recover_audio_from_checkpoints: () => ({ status: 'none', chunk_count: 0, estimated_duration_seconds: 0, audio_file_path: null, message: 'Nothing to recover' }),
    cleanup_checkpoints: () => null,

    // Import and retranscription (beta)
    select_and_validate_audio_command: () => ({
      path: '/mock/audio/sample-interview.m4a',
      filename: 'sample-interview.m4a',
      duration_seconds: 754,
      size_bytes: 6_200_000,
      format: 'm4a',
    }),
    validate_audio_file_command: ({ path }) => ({
      path,
      filename: String(path).split(/[\\/]/).pop() ?? 'audio',
      duration_seconds: 300,
      size_bytes: 2_400_000,
      format: String(path).split('.').pop() ?? 'wav',
    }),
    start_import_audio_command: ({ title }) => {
      void (async () => {
        for (const p of [10, 35, 60, 85, 100]) {
          await sleep(500);
          emit('import-progress', { stage: p < 100 ? 'transcribing' : 'saving', progress_percentage: p, message: `Transcribing audio (${p}%)` });
        }
        meetingCounter += 1;
        const id = `mock-${meetingCounter}`;
        meetings.unshift(makeMeeting(id, title || 'Imported audio', 0, 20, false));
        emit('import-complete', { meeting_id: id, title, segments_count: 20, duration_seconds: 300 });
      })();
      return { message: 'Import started' };
    },
    cancel_import_command: () => null,
    start_retranscription_command: ({ meetingId }) => {
      void (async () => {
        for (const p of [15, 45, 75, 100]) {
          await sleep(500);
          emit('retranscription-progress', { meeting_id: meetingId, stage: 'transcribing', progress_percentage: p, message: `Transcribing audio (${p}%)` });
        }
        emit('retranscription-complete', { meeting_id: meetingId, segments_count: findMeeting(meetingId)?.transcripts.length ?? 0, duration_seconds: 300, language: null });
      })();
      return { meeting_id: meetingId, message: 'Retranscription started' };
    },
    cancel_retranscription_command: () => null,

    // Transcription tuning: vocabulary and the second pass
    tuning_get_settings: () => tuning,
    tuning_set_words: ({ words }) => {
      tuning = { ...tuning, words: (words as typeof tuning.words).filter((w) => w.term.trim()) };
      return tuning;
    },
    tuning_set_second_pass: ({ secondPass }) => {
      tuning = { ...tuning, secondPass: (secondPass as typeof tuning.secondPass) ?? null };
      return tuning;
    },
    tuning_second_pass_status: () => secondPassFor,
    tuning_start_second_pass: ({ meetingId }) => {
      if (!tuning.secondPass) return false;
      secondPassFor = meetingId as string;
      void (async () => {
        for (const p of [10, 40, 70, 100]) {
          await sleep(900);
          emit('retranscription-progress', { meeting_id: meetingId, stage: 'transcribing', progress_percentage: p, message: `Transcribing audio (${p}%)` });
        }
        secondPassFor = null;
        emit('retranscription-complete', { meeting_id: meetingId, segments_count: findMeeting(meetingId as string)?.transcripts.length ?? 0, duration_seconds: 300, language: null });
        emit('second-pass-finished', { meeting_id: meetingId });
      })();
      return true;
    },
    privacy_get_settings: () => ({
      preferences: privacy,
      encryption: { available: true, encrypted: false, error: null, changed: null },
    }),
    privacy_preview_retention: (a) => retentionSweep(a, false),
    privacy_set_retention: (a) => {
      privacy.deleteMeetingsAfterDays = (a.deleteMeetingsAfterDays as number | null) ?? null;
      privacy.deleteAudioAfterDays = (a.deleteAudioAfterDays as number | null) ?? null;
      logActivity('you', 'retention.changed', null, { meetingsDays: privacy.deleteMeetingsAfterDays, recordingsDays: privacy.deleteAudioAfterDays });
      return retentionSweep(a, true);
    },
    privacy_set_encryption: ({ on }) => {
      privacy.encryptMeetings = Boolean(on);
      return null;
    },
    privacy_restart: () => {
      throw 'Restarting is only possible in the desktop app.';
    },
    privacy_list_activity: ({ limit, before }) =>
      [...activity]
        .reverse()
        .filter((e) => before == null || e.id < (before as number))
        .slice(0, (limit as number) ?? 100)
        .map((e) => ({ ...e, prevHash: '', hash: '' })),
    privacy_check_activity: () => ({ entries: activity.length, intact: true, firstBroken: null }),
    privacy_export_activity: () => {
      logActivity('you', 'activity.exported', null, { entries: activity.length });
      return 'swaraloka-activity.json';
    },

    // Marked moments: kept for the live recording only; the synthetic meetings have none.
    mark_moment: () => {
      if (!rec.active) throw 'Nothing is recording.';
      const at = rec.seconds;
      if (!mockMarks.some((m) => Math.abs(m - at) < 2)) {
        mockMarks.push(at);
        emit('bookmark-added', { at });
      }
      return at;
    },
    get_recording_bookmarks: () => mockMarks,
    get_meeting_bookmarks: () => [],

    // Audio level monitoring (synthetic levels are not generated)
    start_audio_level_monitoring: () => null,
    stop_audio_level_monitoring: () => null,
  };

  async function invoke(cmd: string, args: Args = {}): Promise<unknown> {
    const handler = handlers[cmd];
    if (handler) {
      // Return copies so the UI cannot mutate the mock's state by accident.
      const result = await handler(args);
      return result === undefined ? null : JSON.parse(JSON.stringify(result));
    }
    if (cmd.startsWith('plugin:')) return null;
    console.warn(`[tauri-mock] Unhandled command: ${cmd}`);
    return null;
  }

  w.__TAURI_INTERNALS__ = {
    invoke,
    transformCallback,
    unregisterCallback: (id: number) => callbacks.delete(id),
    runCallback: (id: number, data: unknown) => callbacks.get(id)?.(data),
    callbacks,
    convertFileSrc: (filePath: string) => filePath,
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { windowLabel: 'main', label: 'main' },
    },
    plugins: { path: { sep: '/', delimiter: ':' } },
  };
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (_event: string, id: number) => callbacks.delete(id),
  };
  // Lets a developer push events from the console, for example
  // __tauriMock.emit('transcription-error', { error: 'x', userMessage: 'y', actionable: false, phase: 'active' }).
  w.__tauriMock = { emit, meetings, rec };

  console.info('[tauri-mock] Synthetic native layer installed. Flags:', flags);
}
