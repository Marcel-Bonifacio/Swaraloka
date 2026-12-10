// Action items across meetings: types and the grouping the Action items page shows.

export interface ActionItem {
  id: string;
  meeting_id: string | null;
  meeting_title: string | null;
  meeting_date: string | null;
  text: string;
  owner: string | null;
  due: string | null;
  done: boolean;
  source: 'summary' | 'manual';
}

export type ActionStatus = 'open' | 'done';

export const ACTION_LIMITS = { text: 500, field: 80 } as const;

export interface ActionGroup {
  /** The meeting's id, or null for items added by hand. */
  meetingId: string | null;
  title: string;
  date: string | null;
  items: ActionItem[];
}

/** Groups items by meeting, keeping the order they arrive in. Items with no meeting come first. */
export function groupByMeeting(items: ActionItem[]): ActionGroup[] {
  const groups: ActionGroup[] = [];
  const byMeeting = new Map<string | null, ActionGroup>();
  for (const item of items) {
    let group = byMeeting.get(item.meeting_id);
    if (!group) {
      group = {
        meetingId: item.meeting_id,
        title: item.meeting_id ? item.meeting_title?.trim() || 'Untitled' : 'Added by you',
        date: item.meeting_date,
        items: [],
      };
      byMeeting.set(item.meeting_id, group);
      if (item.meeting_id === null) groups.unshift(group);
      else groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}

/** "Ana · Friday", "Ana", "Due Friday" or nothing. */
export function itemDetail(item: Pick<ActionItem, 'owner' | 'due'>): string | null {
  const owner = item.owner?.trim();
  const due = item.due?.trim();
  if (owner && due) return `${owner} · ${due}`;
  if (owner) return owner;
  if (due) return `Due ${due}`;
  return null;
}

/** Why an item can't be saved, or null when it can. */
export function actionProblem(text: string, owner: string, due: string): string | null {
  if (!text.trim()) return 'Write what needs doing.';
  if (text.trim().length > ACTION_LIMITS.text) return `Keep it under ${ACTION_LIMITS.text} characters.`;
  if (owner.trim().length > ACTION_LIMITS.field) return `Keep the owner under ${ACTION_LIMITS.field} characters.`;
  if (due.trim().length > ACTION_LIMITS.field) return `Keep the due date under ${ACTION_LIMITS.field} characters.`;
  return null;
}
