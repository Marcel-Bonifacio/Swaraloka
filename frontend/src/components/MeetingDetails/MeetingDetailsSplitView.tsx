import type { ReactNode } from 'react';
import { Tab, TabList, TabPanel, Tabs } from '@/components/ui/tabs';

export type MeetingDetailsTab = 'summary' | 'transcript';

interface MeetingDetailsSplitViewProps {
  transcript: ReactNode;
  summary: ReactNode;
  activeTab: MeetingDetailsTab;
  onTabChange: (tab: MeetingDetailsTab) => void;
}

/**
 * Summary and transcript behind underline tabs, one readable column at a time (this replaced the
 * side-by-side split, which left the transcript too narrow). The summary panel stays mounted while
 * the transcript is on show, so an edit in progress survives a tab switch.
 */
export function MeetingDetailsSplitView({ transcript, summary, activeTab, onTabChange }: MeetingDetailsSplitViewProps) {
  return (
    <Tabs value={activeTab} onChange={onTabChange} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="shrink-0 px-6 pt-5 min-[1000px]:px-8">
        <TabList aria-label="Meeting" className="mx-auto w-full max-w-[760px]">
          <Tab value="summary">Summary</Tab>
          <Tab value="transcript">Transcript</Tab>
        </TabList>
      </div>
      <TabPanel value="summary" keepMounted className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
        {summary}
      </TabPanel>
      <TabPanel value="transcript" className="flex min-h-0 flex-1 flex-col">
        {transcript}
      </TabPanel>
    </Tabs>
  );
}
