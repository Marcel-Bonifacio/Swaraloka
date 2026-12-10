import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import {
  CalendarDays,
  FolderPlus,
  ListChecks,
  MessageCircleQuestion,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Upload,
  X,
} from 'lucide-react';
import { useRouter, usePathname } from '@/lib/navigation';
import { useSidebar, type CurrentMeeting } from './SidebarProvider';
import { groupMeetings, meetingTimeLabel, formatElapsed } from './groupMeetings';
import { RecordingStatus, useRecordingState } from '@/contexts/RecordingStateContext';
import { useImportDialog } from '@/contexts/ImportDialogContext';
import { useConfig } from '@/contexts/ConfigContext';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input, SearchInput } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Label } from '@/components/ui/label';
import { MenuItem, MoreMenu } from '@/components/ui/menu';
import { Spinner } from '@/components/ui/spinner';
import Logo from '../Logo';
import { shouldFocusSearchOnSlash } from '@/lib/utils';
import { highlightParts } from '@/lib/search-highlight';
import {
  buildFolderTree,
  parseViewOptions,
  sortMeetings,
  type Folder,
  type ViewOptions,
} from '@/lib/meeting-organize';
import {
  FolderNameDialog,
  FolderTreeView,
  MoveDialog,
  ViewOptionsMenu,
  indent,
  isOurDrag,
  readDrag,
  startDrag,
  useOpenFolders,
  type DragItem,
} from './FolderTree';

const VIEW_STORAGE_KEY = 'swaraloka.meetingView';

function readViewPreference(): ViewOptions {
  try {
    return parseViewOptions(typeof window !== 'undefined' ? window.localStorage?.getItem(VIEW_STORAGE_KEY) : null);
  } catch {
    return parseViewOptions(null);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Sidebar widths in px (spec: 248 expanded, 64 collapsed). */
export const SIDEBAR_WIDTH = 248;
export const SIDEBAR_COLLAPSED_WIDTH = 64;

const INTRO_MEETING: CurrentMeeting = { id: 'intro-call', title: '+ New Call' };

/** Pause after typing before searching, so each key press doesn't start a search. */
const SEARCH_DELAY_MS = 150;

/** Wraps a collapsed-rail control in a tooltip that names it (the control has the same aria-label). */
function RailTooltip({
  label,
  side = 'right',
  children,
}: {
  label: string;
  side?: 'right' | 'bottom';
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A sidebar row (Import audio, Settings): icon and label, or an icon with a tooltip when collapsed. */
function SidebarButton({
  icon,
  label,
  collapsed,
  active = false,
  onClick,
  disabled,
}: {
  icon: ReactNode;
  label: string;
  collapsed: boolean;
  active?: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  const button = (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={collapsed ? label : undefined}
      aria-current={active ? 'page' : undefined}
      className={clsx(
        'flex items-center gap-2.5 rounded-control text-body text-ink transition-colors duration-150 ease-out',
        'disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0',
        collapsed ? 'size-10 justify-center' : 'h-8 w-full px-2.5',
        active ? 'bg-bg font-medium dark:bg-subtle' : 'hover:bg-fill',
      )}
    >
      {icon}
      {!collapsed && <span className="truncate">{label}</span>}
    </button>
  );
  return collapsed ? <RailTooltip label={label}>{button}</RailTooltip> : button;
}

/**
 * The black pill "New recording". While recording: a red dot, "Recording" (or "Paused") and the
 * elapsed time; a click returns to the recorder. While stopping: "Saving…".
 */
function RecordButton({ collapsed }: { collapsed: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const { handleRecordingToggle } = useSidebar();
  const { isRecording, isPaused, activeDuration, isStartingRecording, isStopping, isProcessing, isSaving, status } =
    useRecordingState();
  // A saved recording stays "completed" for about 2 s while the app opens the meeting; starting a new
  // recording in that window would be reset by the pending navigation, so the button waits it out.
  const isSaved = status === RecordingStatus.COMPLETED;
  const isFinishing = !isRecording && (isStopping || isProcessing || isSaving || isSaved);

  let label: string;
  let content: ReactNode;
  let onClick: () => void;
  let disabled = false;

  if (isRecording) {
    const elapsed = formatElapsed(activeDuration);
    const state = isPaused ? 'Paused' : 'Recording';
    label = `${state}, ${elapsed}. Show recorder`;
    onClick = () => {
      // Recording controls live on Home; Stop and Pause are there (and in the tray).
      if (pathname !== '/') router.push('/');
    };
    content = (
      <>
        <span
          aria-hidden="true"
          className={clsx('size-2 shrink-0 rounded-full', isPaused ? 'bg-on-brand/50' : 'rec-pulse bg-rec')}
        />
        {!collapsed && <span className="truncate">{state}</span>}
        {!collapsed && <span className="ml-auto tabular-nums">{elapsed}</span>}
      </>
    );
  } else if (isStartingRecording || isFinishing) {
    label = isStartingRecording ? 'Starting…' : isSaved ? 'Saved' : 'Saving…';
    disabled = true;
    onClick = () => {};
    content = (
      <>
        <Spinner size={14} className="text-current" />
        {!collapsed && <span className="truncate">{label}</span>}
      </>
    );
  } else {
    label = 'New recording';
    onClick = handleRecordingToggle;
    content = (
      <>
        <Mic aria-hidden="true" className="size-4 shrink-0" />
        {!collapsed && <span className="truncate">New recording</span>}
      </>
    );
  }

  const button = (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={collapsed || isRecording ? label : undefined}
      aria-busy={disabled || undefined}
      className={clsx(
        'flex shrink-0 items-center gap-2 rounded-full bg-brand text-body font-medium text-on-brand',
        'transition-colors duration-150 ease-out hover:bg-brand-2 active:opacity-80',
        'disabled:cursor-default disabled:hover:bg-brand',
        collapsed ? 'size-10 justify-center' : 'h-10 w-full px-4',
      )}
    >
      {content}
    </button>
  );

  return collapsed ? <RailTooltip label={label}>{button}</RailTooltip> : button;
}

function MeetingRow({
  meeting,
  active,
  match,
  query,
  depth = 0,
  onOpen,
  onRename,
  onMove,
  onDelete,
}: {
  meeting: CurrentMeeting;
  active: boolean;
  match?: string;
  query: string;
  /** Folder nesting level, for the indent in the folder view. */
  depth?: number;
  onOpen: () => void;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const time = meetingTimeLabel(meeting.createdAt);
  return (
    <li
      className={clsx(
        'group relative rounded-control transition-colors duration-150 ease-out',
        active ? 'bg-bg dark:bg-subtle' : 'hover:bg-fill',
      )}
    >
      <button
        type="button"
        draggable
        onDragStart={(event) => startDrag(event, { kind: 'meeting', id: meeting.id })}
        onClick={onOpen}
        aria-current={active ? 'page' : undefined}
        className="flex w-full min-w-0 flex-col rounded-control py-1.5 pr-2.5 text-left"
        style={{ paddingLeft: depth > 0 ? indent(depth) + 8 : 10 }}
      >
        <span className="flex w-full min-w-0 items-baseline gap-2">
          <span className={clsx('min-w-0 flex-1 truncate text-body text-ink', active && 'font-medium')}>
            {meeting.title || 'Untitled'}
          </span>
          {/* Reserves room for the More button, which replaces the time on hover. */}
          <span
            className={clsx(
              'min-w-7 shrink-0 text-right text-small text-muted tabular-nums transition-opacity duration-150 ease-out',
              'group-hover:opacity-0 group-focus-within:opacity-0',
              menuOpen && 'opacity-0',
            )}
          >
            {time}
          </span>
        </span>
        {match && (
          <span className="mt-0.5 line-clamp-2 text-small text-muted">
            {highlightParts(match, query).map((part, i) =>
              part.hit ? (
                <span key={i} className="font-medium text-ink">
                  {part.text}
                </span>
              ) : (
                part.text
              ),
            )}
          </span>
        )}
      </button>
      <div
        className={clsx(
          'absolute right-0.5 top-0.5 transition-opacity duration-150 ease-out',
          'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
          menuOpen && 'opacity-100',
        )}
      >
        <MoreMenu size="sm" open={menuOpen} onOpenChange={setMenuOpen} className="min-w-[160px]">
          <MenuItem onSelect={onRename}>Rename…</MenuItem>
          <MenuItem onSelect={onMove}>Move to…</MenuItem>
          <MenuItem destructive onSelect={onDelete}>
            Delete…
          </MenuItem>
        </MoreMenu>
      </div>
    </li>
  );
}

/** Body of the rename dialog; mounted only while the dialog is open so the text is selected on open. */
function RenameForm({
  initialTitle,
  busy,
  onSave,
  onCancel,
}: {
  initialTitle: string;
  busy: boolean;
  onSave: (title: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialTitle);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(value);
      }}
    >
      <DialogHeader>
        <DialogTitle>Rename meeting</DialogTitle>
      </DialogHeader>
      <div className="grid gap-1.5">
        <Label htmlFor="meeting-title">Title</Label>
        <Input
          ref={inputRef}
          id="meeting-title"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Untitled"
          disabled={busy}
        />
      </div>
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !value.trim()} aria-busy={busy || undefined}>
          {busy ? <Spinner size={14} className="text-current" /> : null}
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

export default function Sidebar() {
  const router = useRouter();
  const pathname = usePathname();
  const {
    currentMeeting,
    setCurrentMeeting,
    isCollapsed,
    toggleCollapse,
    searchTranscripts,
    searchResults,
    isSearching,
    meetings,
    setMeetings,
    folders,
    refetchFolders,
  } = useSidebar();
  const { openImportDialog } = useImportDialog();
  const { betaFeatures } = useConfig();

  const [searchQuery, setSearchQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const focusSearchAfterExpand = useRef(false);
  const [renameTarget, setRenameTarget] = useState<CurrentMeeting | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CurrentMeeting | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Grouping, sorting and folders
  const [view, setViewState] = useState<ViewOptions>(readViewPreference);
  const setView = (next: ViewOptions) => {
    setViewState(next);
    try {
      window.localStorage?.setItem(VIEW_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Not saved; the default view returns next time.
    }
  };
  const { open: openFolders, toggle: toggleFolder } = useOpenFolders();
  const [folderDialog, setFolderDialog] = useState<
    { mode: 'create'; parent: Folder | null } | { mode: 'rename'; folder: Folder } | null
  >(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [folderDeleteTarget, setFolderDeleteTarget] = useState<Folder | null>(null);
  const [moveTarget, setMoveTarget] = useState<
    { kind: 'meeting' | 'folder'; id: string; name: string; currentFolderId: string | null } | null
  >(null);
  const [moving, setMoving] = useState(false);
  const [dropOnList, setDropOnList] = useState(false);

  // Focus the search field after "Search" was used in the collapsed sidebar.
  useEffect(() => {
    if (!isCollapsed && focusSearchAfterExpand.current) {
      focusSearchAfterExpand.current = false;
      searchRef.current?.focus();
    }
  }, [isCollapsed]);

  const expandAndFocusSearch = () => {
    focusSearchAfterExpand.current = true;
    if (isCollapsed) toggleCollapse();
    else searchRef.current?.focus();
  };

  // "/" focuses the search field, unless the user is typing in a text field.
  const expandAndFocusSearchRef = useRef(expandAndFocusSearch);
  expandAndFocusSearchRef.current = expandAndFocusSearch;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldFocusSearchOnSlash(event, document.activeElement, !!document.querySelector('dialog[open]'))) return;
      event.preventDefault();
      expandAndFocusSearchRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(searchTimer.current), []);

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    clearTimeout(searchTimer.current);
    if (!value.trim()) {
      void searchTranscripts(value);
      return;
    }
    searchTimer.current = setTimeout(() => void searchTranscripts(value), SEARCH_DELAY_MS);
  };

  const query = searchQuery.trim().toLowerCase();
  const matchById = useMemo(() => {
    const map = new Map<string, string>();
    if (query) for (const r of searchResults) map.set(r.id, r.matchContext);
    return map;
  }, [query, searchResults]);

  // Search: meetings found by the full-text search, or a title containing the query.
  const visibleMeetings = useMemo(() => {
    if (!query) return meetings;
    return meetings.filter((m) => matchById.has(m.id) || (m.title ?? '').toLowerCase().includes(query));
  }, [meetings, query, matchById]);

  // While searching, results are always grouped by date.
  const groupBy = query ? 'date' : view.groupBy;
  const sortedMeetings = useMemo(() => sortMeetings(visibleMeetings, view.sortBy), [visibleMeetings, view.sortBy]);
  const groups = useMemo(() => {
    if (groupBy === 'none') return sortedMeetings.length ? [{ label: '', meetings: sortedMeetings }] : [];
    const byDate = groupMeetings(sortedMeetings);
    return view.sortBy === 'oldest' ? byDate.reverse() : byDate;
  }, [groupBy, sortedMeetings, view.sortBy]);
  const tree = useMemo(
    () => (groupBy === 'folder' ? buildFolderTree(folders, visibleMeetings, view.sortBy) : null),
    [groupBy, folders, visibleMeetings, view.sortBy],
  );

  const openMeeting = (meeting: CurrentMeeting) => {
    setCurrentMeeting({ id: meeting.id, title: meeting.title });
    router.push(meeting.id.startsWith('intro-call') ? '/' : `/meeting-details?id=${meeting.id}`);
  };

  const goToSettings = () => router.push('/settings');
  const goToCalendar = () => router.push('/calendar');

  const saveFolderName = async (name: string) => {
    const dialog = folderDialog;
    if (!dialog) return;
    setFolderBusy(true);
    setFolderError(null);
    try {
      if (dialog.mode === 'create') {
        await invoke('api_create_folder', { name, parentId: dialog.parent?.id ?? null });
        if (dialog.parent) toggleFolder(dialog.parent.id, true);
        // Show the new folder.
        if (view.groupBy !== 'folder') setView({ ...view, groupBy: 'folder' });
      } else {
        await invoke('api_rename_folder', { folderId: dialog.folder.id, name });
      }
      await refetchFolders();
      setFolderDialog(null);
    } catch (error) {
      setFolderError(errorText(error));
    } finally {
      setFolderBusy(false);
    }
  };

  const moveItem = async (item: DragItem, folderId: string | null) => {
    try {
      if (item.kind === 'meeting') {
        const meeting = meetings.find((m) => m.id === item.id);
        if (!meeting || (meeting.folderId ?? null) === folderId) return;
        await invoke('api_move_meetings', { meetingIds: [item.id], folderId });
        setMeetings((list) => list.map((m) => (m.id === item.id ? { ...m, folderId } : m)));
      } else {
        const folder = folders.find((f) => f.id === item.id);
        if (!folder || folder.parent_id === folderId) return;
        await invoke('api_move_folder', { folderId: item.id, parentId: folderId });
        await refetchFolders();
      }
      if (folderId) toggleFolder(folderId, true);
    } catch (error) {
      toast.error("Couldn't move it.", { description: errorText(error) });
    }
  };

  const handleMove = async (folderId: string | null) => {
    if (!moveTarget) return;
    setMoving(true);
    await moveItem({ kind: moveTarget.kind, id: moveTarget.id }, folderId);
    setMoving(false);
    setMoveTarget(null);
  };

  const handleDeleteFolder = async () => {
    const target = folderDeleteTarget;
    if (!target) return;
    setFolderBusy(true);
    try {
      await invoke('api_delete_folder', { folderId: target.id });
      // Its meetings and folders now sit where the deleted folder was.
      setMeetings((list) => list.map((m) => (m.folderId === target.id ? { ...m, folderId: target.parent_id } : m)));
      await refetchFolders();
    } catch (error) {
      toast.error("Couldn't delete the folder.", { description: errorText(error) });
    } finally {
      setFolderBusy(false);
      setFolderDeleteTarget(null);
    }
  };

  const folderActions = {
    onNewFolder: (parent: Folder) => {
      setFolderError(null);
      setFolderDialog({ mode: 'create', parent });
    },
    onRename: (folder: Folder) => {
      setFolderError(null);
      setFolderDialog({ mode: 'rename', folder });
    },
    onMove: (folder: Folder) =>
      setMoveTarget({ kind: 'folder', id: folder.id, name: folder.name, currentFolderId: folder.parent_id }),
    onDelete: (folder: Folder) => setFolderDeleteTarget(folder),
    onDrop: (item: DragItem, folderId: string | null) => void moveItem(item, folderId),
  };

  const renderMeeting = (meeting: CurrentMeeting, depth = 0) => (
    <MeetingRow
      key={meeting.id}
      meeting={meeting}
      depth={depth}
      active={currentMeeting?.id === meeting.id}
      match={matchById.get(meeting.id)}
      query={query}
      onOpen={() => openMeeting(meeting)}
      onRename={() => setRenameTarget(meeting)}
      onMove={() =>
        setMoveTarget({ kind: 'meeting', id: meeting.id, name: meeting.title, currentFolderId: meeting.folderId ?? null })
      }
      onDelete={() => setDeleteTarget(meeting)}
    />
  );

  // Dropping on the list itself, outside any folder, takes a meeting or folder out of its folder.
  const listDropProps =
    groupBy === 'folder'
      ? {
          onDragOver: (event: DragEvent) => {
            if (!isOurDrag(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setDropOnList(true);
          },
          onDragLeave: (event: DragEvent) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOnList(false);
          },
          onDrop: (event: DragEvent) => {
            setDropOnList(false);
            const item = readDrag(event);
            if (!item) return;
            event.preventDefault();
            void moveItem(item, null);
          },
        }
      : {};

  const handleDelete = async () => {
    const target = deleteTarget;
    if (!target) return;
    setDeleting(true);
    try {
      await invoke('api_delete_meeting', { meetingId: target.id });
      // The row disappears from the list, so no toast.
      setMeetings(meetings.filter((m) => m.id !== target.id));
      // If deleting the active meeting, navigate to home
      if (currentMeeting?.id === target.id) {
        setCurrentMeeting(INTRO_MEETING);
        router.push('/');
      }
    } catch (error) {
      console.error('Failed to delete meeting:', error);
      toast.error("Couldn't delete the meeting.", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  const handleRename = async (rawTitle: string) => {
    const target = renameTarget;
    if (!target) return;
    const newTitle = rawTitle.trim();
    if (!newTitle) return; // Save is disabled while the title is empty.
    setRenaming(true);
    try {
      await invoke('api_save_meeting_title', { meetingId: target.id, title: newTitle });
      // The new title shows in the list, so no toast.
      setMeetings(meetings.map((m) => (m.id === target.id ? { ...m, title: newTitle } : m)));
      if (currentMeeting?.id === target.id) {
        setCurrentMeeting({ id: target.id, title: newTitle });
      }
      setRenameTarget(null);
    } catch (error) {
      console.error('Failed to update meeting title:', error);
      toast.error("Couldn't rename the meeting.", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setRenaming(false);
    }
  };

  const collapsed = isCollapsed;
  const isSettings = pathname === '/settings';
  const isActions = pathname === '/actions';
  const isCalendar = pathname === '/calendar';
  const collapseLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar';

  return (
    <aside
      aria-label="Sidebar"
      className="flex h-full shrink-0 flex-col overflow-hidden bg-sidebar transition-[width] duration-150 ease-out"
      style={{ width: collapsed ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_WIDTH }}
    >
      {/* Header: lockup (opens About) and the collapse toggle */}
      <div
        className={clsx(
          'flex shrink-0 gap-1 pt-3',
          collapsed ? 'flex-col items-center px-3' : 'items-center justify-between pl-3 pr-2',
        )}
      >
        <Logo isCollapsed={collapsed} className={collapsed ? 'size-10' : 'h-10 px-1.5'} />
        <RailTooltip label={collapseLabel} side={collapsed ? 'right' : 'bottom'}>
          <IconButton label={collapseLabel} title="" onClick={toggleCollapse} aria-expanded={!collapsed}>
            {collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
          </IconButton>
        </RailTooltip>
      </div>

      {/* New recording, search and Ask */}
      <div className={clsx('flex shrink-0 flex-col gap-3 pt-4', collapsed ? 'items-center px-3' : 'px-3')}>
        <RecordButton collapsed={collapsed} />
        {collapsed ? (
          <SidebarButton icon={<Search aria-hidden="true" />} label="Search" collapsed onClick={expandAndFocusSearch} />
        ) : (
          <div className="relative">
            <SearchInput
              ref={searchRef}
              value={searchQuery}
              onChange={(event) => handleSearchChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && searchQuery) {
                  event.preventDefault();
                  handleSearchChange('');
                }
              }}
              placeholder="Search"
              aria-label="Search meetings"
              hint={<Kbd>/</Kbd>}
              className="bg-bg [&::-webkit-search-cancel-button]:hidden"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  handleSearchChange('');
                  searchRef.current?.focus();
                }}
                aria-label="Clear search"
                title="Clear search"
                className="absolute right-1.5 top-1/2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-full bg-fill-strong text-muted transition-colors duration-150 ease-out hover:text-ink"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
        <SidebarButton
          icon={<MessageCircleQuestion aria-hidden="true" />}
          label="Ask"
          collapsed={collapsed}
          active={pathname === '/ask'}
          onClick={() => router.push('/ask')}
        />
      </div>

      {/* Meeting list (expanded only) */}
      {!collapsed ? (
        <nav
          aria-label="Meetings"
          className={clsx(
            'custom-scrollbar mt-3 min-h-0 flex-1 overflow-y-auto px-3 pb-3 transition-colors duration-150 ease-out',
            dropOnList && 'bg-fill',
          )}
          {...listDropProps}
        >
          <div className="flex items-center justify-between gap-1 pb-1 pl-2.5">
            <h2 className="text-small font-medium text-muted">{query ? 'Results' : 'Meetings'}</h2>
            <div className="flex items-center">
              <IconButton
                label="New folder"
                size="sm"
                onClick={() => {
                  setFolderError(null);
                  setFolderDialog({ mode: 'create', parent: null });
                }}
              >
                <FolderPlus aria-hidden="true" />
              </IconButton>
              <ViewOptionsMenu value={view} onChange={setView} />
            </div>
          </div>
          <div aria-live="polite" className="sr-only">
            {query && !isSearching ? `${visibleMeetings.length} ${visibleMeetings.length === 1 ? 'meeting' : 'meetings'} found` : ''}
          </div>
          {query && isSearching && (
            <p className="flex items-center gap-2 px-2.5 py-1.5 text-small text-muted">
              <Spinner size={12} className="text-muted" />
              Searching…
            </p>
          )}
          {tree ? (
            <ul className="mt-1 flex flex-col gap-px">
              <FolderTreeView
                nodes={tree.folders}
                open={openFolders}
                toggle={toggleFolder}
                actions={folderActions}
                renderMeeting={renderMeeting}
              />
              {tree.meetings.map((meeting) => renderMeeting(meeting))}
            </ul>
          ) : (
            groups.map((group) => (
              <section key={group.label || 'all'} className="mt-4 first:mt-1">
                {group.label && <h3 className="px-2.5 pb-1 text-small font-medium text-muted">{group.label}</h3>}
                <ul className="flex flex-col gap-px">{group.meetings.map((meeting) => renderMeeting(meeting))}</ul>
              </section>
            ))
          )}
          {(tree ? tree.folders.length + tree.meetings.length === 0 : groups.length === 0) && !(query && isSearching) && (
            <div className="px-2.5 py-6">
              {query ? (
                <>
                  <p className="text-body font-medium text-ink">No results</p>
                  <p className="mt-1 text-small text-muted">No meeting titles, transcripts or summaries match this search.</p>
                </>
              ) : (
                <>
                  <p className="text-body font-medium text-ink">No meetings yet</p>
                  <p className="mt-1 text-small text-muted">Recordings you save appear here.</p>
                </>
              )}
            </div>
          )}
        </nav>
      ) : (
        <div className="flex-1" />
      )}

      {/* Footer: Action items, Calendar, Import audio and Settings */}
      <div className={clsx('flex shrink-0 flex-col gap-0.5 pb-3 pt-2', collapsed ? 'items-center px-3' : 'px-3')}>
        <SidebarButton
          icon={<ListChecks aria-hidden="true" />}
          label="Action items"
          collapsed={collapsed}
          active={isActions}
          onClick={() => router.push('/actions')}
        />
        <SidebarButton
          icon={<CalendarDays aria-hidden="true" />}
          label="Calendar"
          collapsed={collapsed}
          active={isCalendar}
          onClick={goToCalendar}
        />
        {betaFeatures.importAndRetranscribe && (
          <SidebarButton
            icon={<Upload aria-hidden="true" />}
            label="Import audio"
            collapsed={collapsed}
            onClick={() => openImportDialog()}
          />
        )}
        <SidebarButton
          icon={<Settings aria-hidden="true" />}
          label="Settings"
          collapsed={collapsed}
          active={isSettings}
          onClick={goToSettings}
        />
      </div>

      {/* Delete confirmation */}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={deleteTarget?.title ? `Delete “${deleteTarget.title}”?` : 'Delete this meeting?'}
        description="The transcript and summary will be deleted. The recording folder stays on this computer. You can't undo this."
        confirmLabel="Delete"
        tone="danger"
        busy={deleting}
        onConfirm={handleDelete}
      />

      {/* Folders */}
      <FolderNameDialog
        open={folderDialog !== null}
        title={
          folderDialog?.mode === 'rename'
            ? 'Rename folder'
            : folderDialog?.parent
              ? `New folder in “${folderDialog.parent.name}”`
              : 'New folder'
        }
        initialName={folderDialog?.mode === 'rename' ? folderDialog.folder.name : ''}
        confirmLabel={folderDialog?.mode === 'rename' ? 'Save' : 'Create'}
        busy={folderBusy}
        error={folderError}
        onSave={saveFolderName}
        onCancel={() => setFolderDialog(null)}
      />
      <ConfirmDialog
        open={folderDeleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setFolderDeleteTarget(null);
        }}
        title={`Delete “${folderDeleteTarget?.name ?? ''}”?`}
        description={`Its meetings and folders move to ${
          folderDeleteTarget?.parent_id
            ? `“${folders.find((f) => f.id === folderDeleteTarget.parent_id)?.name ?? 'the folder above'}”`
            : 'the top of the list'
        }. No meetings are deleted.`}
        confirmLabel="Delete folder"
        tone="danger"
        busy={folderBusy}
        onConfirm={handleDeleteFolder}
      />
      <MoveDialog
        target={moveTarget}
        folders={folders}
        busy={moving}
        onMove={handleMove}
        onCancel={() => setMoveTarget(null)}
      />

      {/* Rename */}
      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open && !renaming) setRenameTarget(null);
        }}
      >
        <DialogContent className="max-w-[440px]" showCloseButton={false}>
          {renameTarget && (
            <RenameForm
              initialTitle={renameTarget.title}
              busy={renaming}
              onSave={handleRename}
              onCancel={() => setRenameTarget(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </aside>
  );
}
