import { useState } from 'react';
import { Check } from 'lucide-react';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { MenuItem, MoreMenu } from '@/components/ui/menu';
import { LanguagePickerPopover } from '@/components/LanguagePickerPopover';
import { SettingsRow, SettingsSection } from '@/components/molecules/settings-section';
import { useRecentLanguages } from '@/hooks/useRecentLanguages';
import { labelForCode } from '@/lib/summary-languages';

const MAX_LANGUAGES = 5;

export function SummaryLanguageSettings() {
  const { recents, pinned, addRecent, removeRecent, setPinned } = useRecentLanguages();
  const [pickerOpen, setPickerOpen] = useState(false);
  const full = recents.length >= MAX_LANGUAGES;

  const togglePin = (code: string) => {
    setPinned(pinned === code ? null : code);
  };

  return (
    <SettingsSection
      title="Summary language"
      description={`Up to ${MAX_LANGUAGES} languages to switch between when creating a summary. Without a default, summaries use the main language of the transcript.`}
    >
      {recents.map((code) => {
        const isPinned = pinned === code;
        const label = labelForCode(code);
        return (
          <SettingsRow
            key={code}
            label={label}
            control={
              <>
                {isPinned ? (
                  <span className="inline-flex items-center gap-1 text-small text-muted">
                    <Check aria-hidden="true" className="size-4 text-ok" />
                    Default
                  </span>
                ) : null}
                <MoreMenu size="sm" label={`More for ${label}`}>
                  <MenuItem onSelect={() => togglePin(code)}>
                    {isPinned ? 'Remove default' : 'Make default'}
                  </MenuItem>
                  <MenuItem destructive onSelect={() => removeRecent(code)}>
                    Remove
                  </MenuItem>
                </MoreMenu>
              </>
            }
          />
        );
      })}

      <div className="flex min-h-11 items-center justify-between gap-4 px-4 py-2">
        <span className="text-small text-muted">
          {full ? `You can keep up to ${MAX_LANGUAGES} languages.` : recents.length === 0 ? 'No languages added.' : ''}
        </span>
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger asChild>
            <Button variant="secondary" size="sm" type="button" disabled={full}>
              Add language
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-auto border-0 bg-transparent p-0 shadow-none">
            <LanguagePickerPopover
              mode="settings"
              value={null}
              onChange={(code) => {
                if (code) addRecent(code);
                setPickerOpen(false);
              }}
              onClose={() => setPickerOpen(false)}
            />
          </PopoverContent>
        </Popover>
      </div>
    </SettingsSection>
  );
}
