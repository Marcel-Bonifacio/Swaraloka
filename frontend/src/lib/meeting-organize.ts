// Folders, grouping, sorting and calendar days for the meeting list. Pure functions only.

export interface Folder {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
}

/** The fields of a meeting these helpers use. */
export interface OrganizableMeeting {
  id: string;
  title: string;
  createdAt?: string;
  folderId?: string | null;
  durationSeconds?: number | null;
}

export type GroupBy = 'date' | 'folder' | 'none';
export type SortBy = 'newest' | 'oldest' | 'title' | 'longest';

export interface ViewOptions {
  groupBy: GroupBy;
  sortBy: SortBy;
}

export const DEFAULT_VIEW: ViewOptions = { groupBy: 'date', sortBy: 'newest' };

export const GROUP_LABELS: Record<GroupBy, string> = { date: 'Date', folder: 'Folder', none: 'None' };
export const SORT_LABELS: Record<SortBy, string> = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  title: 'Title',
  longest: 'Longest first',
};

/** Reads saved view options, ignoring anything unknown. */
export function parseViewOptions(raw: string | null | undefined): ViewOptions {
  try {
    const value = raw ? JSON.parse(raw) : null;
    return {
      groupBy: Object.hasOwn(GROUP_LABELS, value?.groupBy) ? value.groupBy : DEFAULT_VIEW.groupBy,
      sortBy: Object.hasOwn(SORT_LABELS, value?.sortBy) ? value.sortBy : DEFAULT_VIEW.sortBy,
    };
  } catch {
    return DEFAULT_VIEW;
  }
}

function time(meeting: OrganizableMeeting): number {
  const t = meeting.createdAt ? Date.parse(meeting.createdAt) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** A sorted copy. Ties fall back to newest first. */
export function sortMeetings<T extends OrganizableMeeting>(meetings: T[], sortBy: SortBy): T[] {
  const newest = (a: T, b: T) => time(b) - time(a);
  const compare: Record<SortBy, (a: T, b: T) => number> = {
    newest,
    oldest: (a, b) => time(a) - time(b),
    title: (a, b) => collator.compare(a.title || 'Untitled', b.title || 'Untitled') || newest(a, b),
    longest: (a, b) => (b.durationSeconds ?? -1) - (a.durationSeconds ?? -1) || newest(a, b),
  };
  return [...meetings].sort(compare[sortBy]);
}

export interface FolderNode<T extends OrganizableMeeting> {
  folder: Folder;
  folders: FolderNode<T>[];
  meetings: T[];
  /** Meetings in this folder and every folder inside it. */
  total: number;
}

export interface FolderTree<T extends OrganizableMeeting> {
  folders: FolderNode<T>[];
  /** Meetings in no folder, or in a folder that no longer exists. */
  meetings: T[];
}

/** Folders (by name) with their meetings (sorted), nested; meetings outside any folder at the top. */
export function buildFolderTree<T extends OrganizableMeeting>(
  folders: Folder[],
  meetings: T[],
  sortBy: SortBy,
): FolderTree<T> {
  const nodes = new Map<string, FolderNode<T>>(
    folders.map((folder) => [folder.id, { folder, folders: [], meetings: [], total: 0 }]),
  );
  const top: FolderNode<T>[] = [];
  for (const node of nodes.values()) {
    const parent = node.folder.parent_id ? nodes.get(node.folder.parent_id) : undefined;
    (parent && !isAncestor(nodes, node.folder.id, parent.folder.id) ? parent.folders : top).push(node);
  }
  const loose: T[] = [];
  for (const meeting of sortMeetings(meetings, sortBy)) {
    const node = meeting.folderId ? nodes.get(meeting.folderId) : undefined;
    (node ? node.meetings : loose).push(meeting);
  }
  const byName = (a: FolderNode<T>, b: FolderNode<T>) => collator.compare(a.folder.name, b.folder.name);
  const finish = (list: FolderNode<T>[]): number => {
    list.sort(byName);
    let sum = 0;
    for (const node of list) {
      node.total = node.meetings.length + finish(node.folders);
      sum += node.total;
    }
    return sum;
  };
  finish(top);
  return { folders: top, meetings: loose };
}

/** True when `folderId` is `candidate` or contains it (guards against cycles in stored data). */
function isAncestor<T extends OrganizableMeeting>(
  nodes: Map<string, FolderNode<T>>,
  folderId: string,
  candidate: string,
): boolean {
  let current: string | null | undefined = candidate;
  for (let steps = 0; current && steps <= nodes.size; steps++) {
    if (current === folderId) return true;
    current = nodes.get(current)?.folder.parent_id;
  }
  return Boolean(current);
}

export interface FolderChoice {
  id: string;
  name: string;
  depth: number;
}

/** Every folder in tree order with its depth, for "Move to" lists. Skips `exclude` and its subfolders. */
export function folderChoices(folders: Folder[], exclude?: string): FolderChoice[] {
  const tree = buildFolderTree(folders, [], 'newest');
  const out: FolderChoice[] = [];
  const walk = (list: FolderNode<OrganizableMeeting>[], depth: number) => {
    for (const node of list) {
      if (node.folder.id === exclude) continue;
      out.push({ id: node.folder.id, name: node.folder.name, depth });
      walk(node.folders, depth + 1);
    }
  };
  walk(tree.folders, 0);
  return out;
}

/** "Work / Clients" for a folder id, or null when it isn't found. */
export function folderPath(folders: Folder[], id: string | null | undefined): string | null {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const names: string[] = [];
  let current = id ? byId.get(id) : undefined;
  while (current && names.length <= folders.length) {
    names.unshift(current.name);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return names.length ? names.join(' / ') : null;
}

// ---------------------------------------------------------------------------------------------
// Calendar

/** A local calendar day as "YYYY-MM-DD". */
export function dayKey(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

/** Meetings by local day, each day's meetings in start order. Meetings without a date are left out. */
export function meetingsByDay<T extends OrganizableMeeting>(meetings: T[]): Map<string, T[]> {
  const days = new Map<string, T[]>();
  for (const meeting of sortMeetings(meetings, 'oldest')) {
    const t = meeting.createdAt ? new Date(meeting.createdAt) : null;
    if (!t || Number.isNaN(t.getTime())) continue;
    const key = dayKey(t);
    days.set(key, [...(days.get(key) ?? []), meeting]);
  }
  return days;
}

export interface CalendarDay {
  date: Date;
  key: string;
  inMonth: boolean;
}

/**
 * The weeks shown for a month: whole weeks from the one holding the 1st to the one holding the
 * last day. `weekStart` is 0 for Sunday, 1 for Monday, and so on.
 */
export function monthGrid(year: number, month: number, weekStart = 1): CalendarDay[][] {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() - weekStart + 7) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const weeks = Math.ceil((offset + daysInMonth) / 7);
  const grid: CalendarDay[][] = [];
  for (let w = 0; w < weeks; w++) {
    const week: CalendarDay[] = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(year, month, 1 - offset + w * 7 + d);
      week.push({ date, key: dayKey(date), inMonth: date.getMonth() === month });
    }
    grid.push(week);
  }
  return grid;
}

/** "42 min" or "1 h 5 min". */
export function formatLength(seconds: number | null | undefined): string | null {
  if (!seconds || seconds <= 0) return null;
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** First day of the week for the user's locale (0 = Sunday), Monday when the browser can't say. */
export function localeWeekStart(locale?: string): number {
  try {
    const loc = new Intl.Locale(locale ?? navigator.language) as Intl.Locale & {
      weekInfo?: { firstDay: number };
      getWeekInfo?: () => { firstDay: number };
    };
    const firstDay = (loc.getWeekInfo?.() ?? loc.weekInfo)?.firstDay;
    if (typeof firstDay === 'number') return firstDay % 7; // 7 means Sunday
  } catch {
    // Fall through.
  }
  return 1;
}
