import { useState } from 'react';
import { Check } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import { Switch } from '@/components/ui/switch';
import type { TranscriptSegmentData } from '@/types';
import type { Person } from '@/lib/speakers';
import type { NameScope } from '@/hooks/meeting-details/useSpeakers';

interface SpeakerNameProps {
  segment: TranscriptSegmentData;
  people: Person[];
  onName: (segment: TranscriptSegmentData, name: string, scope: NameScope) => void;
}

/** A line's speaker name; clicking it picks or types who said it. */
export function SpeakerName({ segment, people, onName }: SpeakerNameProps) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [onlyThisLine, setOnlyThisLine] = useState(false);
  const label = segment.speaker ?? 'Unknown';
  // An unnamed voice or a person can be named everywhere in the meeting at once.
  const hasVoice = segment.speakerGroup !== undefined || segment.speakerId !== undefined;
  const scope: NameScope = hasVoice && !onlyThisLine ? 'all' : 'line';
  const trimmed = typed.trim().replace(/\s+/g, ' ');
  const exists = people.some((p) => p.name.toLowerCase() === trimmed.toLowerCase());
  const matches = people.filter((p) => p.name.toLowerCase().includes(trimmed.toLowerCase()));

  const choose = (name: string) => {
    onName(segment, name, scope);
    setOpen(false);
    setTyped('');
    setOnlyThisLine(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className="rounded-sm text-small font-semibold text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
        aria-label={`Speaker: ${label}. Change who said this`}
      >
        {label}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <Command>
          <CommandInput
            placeholder="Who is this?"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            maxLength={60}
          />
          <CommandList>
            <CommandEmpty>Type a name.</CommandEmpty>
            {trimmed && !exists ? (
              <CommandGroup>
                <CommandItem value={trimmed} onSelect={() => choose(trimmed)}>
                  Call them “{trimmed}”
                </CommandItem>
              </CommandGroup>
            ) : null}
            {matches.length > 0 ? (
              <CommandGroup heading="People">
                {matches.map((person) => (
                  <CommandItem key={person.id} value={person.name} onSelect={() => choose(person.name)}>
                    <span className="min-w-0 flex-1 truncate">{person.name}</span>
                    {person.id === segment.speakerId ? <Check aria-label="Current" /> : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {segment.speakerId && !trimmed ? (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem value="Remove name" onSelect={() => choose('')}>
                    Remove name
                  </CommandItem>
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
          {hasVoice ? (
            <label className="flex items-center justify-between gap-3 border-t border-border px-3 py-2 text-small text-muted">
              Only this line
              <Switch checked={onlyThisLine} onCheckedChange={setOnlyThisLine} aria-label="Only this line" />
            </label>
          ) : null}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
