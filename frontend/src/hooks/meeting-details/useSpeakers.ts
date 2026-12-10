import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import type { TranscriptSegmentData } from '@/types';
import { findResultMessage, type FindSpeakersResult, type Person, type SpeakerModelStatus } from '@/lib/speakers';

/** Which lines a name is given to. */
export type NameScope = 'all' | 'line';

/** Speaker names for one meeting: who is known, finding voices, and naming them. */
export function useSpeakers(meetingId: string | undefined, onChanged: () => void | Promise<void>) {
  const [people, setPeople] = useState<Person[]>([]);
  const [modelReady, setModelReady] = useState(false);
  const [finding, setFinding] = useState(false);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const loadPeople = useCallback(async () => {
    try {
      setPeople(await invoke<Person[]>('api_list_people'));
    } catch (error) {
      console.error('Failed to load people:', error);
    }
  }, []);

  useEffect(() => {
    void loadPeople();
    invoke<SpeakerModelStatus>('speakers_model_status')
      .then((status) => setModelReady(status.downloaded))
      .catch(() => setModelReady(false));
  }, [loadPeople, meetingId]);

  // Names change here, or in the background after a recording.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen<{ meetingId: string }>('speakers-updated', (event) => {
      if (event.payload?.meetingId !== meetingId) return;
      void onChangedRef.current();
      void loadPeople();
    })
      .then((fn) => (disposed ? fn() : (unlisten = fn)))
      .catch((error) => console.error('Speaker listener failed:', error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [meetingId, loadPeople]);

  const findSpeakers = useCallback(async () => {
    if (!meetingId || finding) return;
    setFinding(true);
    const id = toast.loading('Finding speakers…');
    try {
      const result = await invoke<FindSpeakersResult>('api_find_speakers', { meetingId });
      toast.success(findResultMessage(result), { id });
    } catch (error) {
      toast.error("Couldn't find speakers.", { id, description: String(error) });
    } finally {
      setFinding(false);
    }
  }, [meetingId, finding]);

  /** Gives `name` to a line, or with scope 'all' to every line of its voice or person. Empty removes it. */
  const nameSpeaker = useCallback(
    async (segment: TranscriptSegmentData, name: string, scope: NameScope) => {
      if (!meetingId) return;
      const all = scope === 'all';
      const args = {
        meetingId,
        name,
        group: all && segment.speakerGroup !== undefined && !segment.speakerId ? segment.speakerGroup : null,
        personId: all && segment.speakerId ? segment.speakerId : null,
        transcriptId: all && (segment.speakerId || segment.speakerGroup !== undefined) ? null : segment.id,
      };
      try {
        await invoke('api_name_speaker', args);
      } catch (error) {
        toast.error("Couldn't change the name.", { description: String(error) });
      }
    },
    [meetingId],
  );

  return { people, modelReady, finding, findSpeakers, nameSpeaker };
}
