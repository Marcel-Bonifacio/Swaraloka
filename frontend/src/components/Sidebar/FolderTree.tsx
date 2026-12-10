import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { Check, ChevronRight, Folder as FolderIcon, FolderInput, ListFilter } from 'lucide-react';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Menu, MenuItem, MenuSeparator, MoreMenu } from '@/components/ui/menu';
import { Spinner } from '@/components/ui/spinner';
import {
  GROUP_LABELS,
  SORT_LABELS,
  folderChoices,
  type Folder,
  type FolderNode,
  type GroupBy,
  type SortBy,
  type ViewOptions,
} from '@/lib/meeting-organize';
import type { CurrentMeeting } from './SidebarProvider';

// ---------------------------------------------------------------------------------------------
// Drag and drop: meetings and folders can be dropped on a folder, or on the list to leave folders.

const MEETING_TYPE = 'application/x-swaraloka-meeting';
const FOLDER_TYPE = 'application/x-swaraloka-folder';

export type DragItem = { kind: 'meeting' | 'folder'; id: string };

export function startDrag(event: DragEvent, item: DragItem) {
  event.dataTransfer.setData(item.kind === 'meeting' ? MEETING_TYPE : FOLDER_TYPE, item.id);
  event.dataTransfer.effectAllowed = 'move';
}

export function isOurDrag(event: DragEvent): boolean {
  const types = Array.from(event.dataTransfer.types);
  return types.includes(MEETING_TYPE) || types.includes(FOLDER_TYPE);
}

export function readDrag(event: DragEvent): DragItem | null {
  const meeting = event.dataTransfer.getData(MEETING_TYPE);
  if (meeting) return { kind: 'meeting', id: meeting };
  const folder = event.dataTransfer.getData(FOLDER_TYPE);
  return folder ? { kind: 'folder', id: folder } : null;
}

// ---------------------------------------------------------------------------------------------
// Which folders are open, remembered between launches.

const OPEN_FOLDERS_KEY = 'swaraloka.openFolders';

export function useOpenFolders() {
  const [open, setOpen] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(window.localStorage?.getItem(OPEN_FOLDERS_KEY) ?? '[]');
      return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : []);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    try {
      window.localStorage?.setItem(OPEN_FOLDERS_KEY, JSON.stringify([...open]));
    } catch {
      // Not saved; folders open closed next time.
    }
  }, [open]);
  const toggle = useCallback((id: string, value?: boolean) => {
    setOpen((current) => {
      const next = new Set(current);
      if (value ?? !next.has(id)) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  return { open, toggle };
}

// ---------------------------------------------------------------------------------------------
// The tree

export interface FolderActions {
  onNewFolder: (parent: Folder) => void;
  onRename: (folder: Folder) => void;
  onMove: (folder: Folder) => void;
  onDelete: (folder: Folder) => void;
  onDrop: (item: DragItem, folderId: string | null) => void;
}

export function FolderTreeView({
  nodes,
  depth = 0,
  open,
  toggle,
  actions,
  renderMeeting,
}: {
  nodes: FolderNode<CurrentMeeting>[];
  depth?: number;
  open: Set<string>;
  toggle: (id: string, value?: boolean) => void;
  actions: FolderActions;
  renderMeeting: (meeting: CurrentMeeting, depth: number) => ReactNode;
}) {
  return (
    <>
      {nodes.map((node) => (
        <FolderRow
          key={node.folder.id}
          node={node}
          depth={depth}
          isOpen={open.has(node.folder.id)}
          toggle={toggle}
          actions={actions}
        >
          {open.has(node.folder.id) && (
            <ul className="flex flex-col gap-px">
              <FolderTreeView
                nodes={node.folders}
                depth={depth + 1}
                open={open}
                toggle={toggle}
                actions={actions}
                renderMeeting={renderMeeting}
              />
              {node.meetings.map((meeting) => renderMeeting(meeting, depth + 1))}
              {node.total === 0 && (
                <li className="py-1 text-small text-muted" style={{ paddingLeft: indent(depth + 1) + 22 }}>
                  Empty
                </li>
              )}
            </ul>
          )}
        </FolderRow>
      ))}
    </>
  );
}

/** Left padding for a row at `depth`, in px. */
export function indent(depth: number): number {
  return 10 + Math.min(depth, 6) * 14;
}

function FolderRow({
  node,
  depth,
  isOpen,
  toggle,
  actions,
  children,
}: {
  node: FolderNode<CurrentMeeting>;
  depth: number;
  isOpen: boolean;
  toggle: (id: string, value?: boolean) => void;
  actions: FolderActions;
  children: ReactNode;
}) {
  const { folder } = node;
  const [menuOpen, setMenuOpen] = useState(false);
  const [dropping, setDropping] = useState(false);
  // A ref as well as state: several dragover events arrive before the state updates.
  const droppingRef = useRef(false);
  const openTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(openTimer.current), []);

  // The whole folder (its row and its open contents) is the drop target, so dropping on a
  // meeting or on "Empty" inside it puts the item in this folder.
  const onDragOver = (event: DragEvent) => {
    if (!isOurDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    if (!droppingRef.current) {
      droppingRef.current = true;
      setDropping(true);
      // Hovering a closed folder while dragging opens it, as in Finder.
      clearTimeout(openTimer.current);
      if (!isOpen) openTimer.current = setTimeout(() => toggle(folder.id, true), 700);
    }
  };
  const endDrop = () => {
    droppingRef.current = false;
    setDropping(false);
    clearTimeout(openTimer.current);
  };

  return (
    <li
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) endDrop();
      }}
      onDrop={(event) => {
        const item = readDrag(event);
        endDrop();
        if (!item) return;
        event.preventDefault();
        event.stopPropagation();
        if (item.id !== folder.id) actions.onDrop(item, folder.id);
      }}
    >
      <div
        className={clsx(
          'group relative rounded-control transition-colors duration-150 ease-out',
          dropping ? 'bg-fill-strong' : 'hover:bg-fill',
        )}
      >
        <button
          type="button"
          draggable
          onDragStart={(event) => startDrag(event, { kind: 'folder', id: folder.id })}
          onClick={() => toggle(folder.id)}
          aria-expanded={isOpen}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' && !isOpen) toggle(folder.id, true);
            if (event.key === 'ArrowLeft' && isOpen) toggle(folder.id, false);
          }}
          aria-label={`${folder.name}, ${node.total === 1 ? '1 meeting' : `${node.total} meetings`}`}
          className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-control pr-2.5 text-left"
          style={{ paddingLeft: indent(depth) - 4 }}
        >
          <ChevronRight
            aria-hidden="true"
            className={clsx(
              'size-3.5 shrink-0 text-muted transition-transform duration-150 ease-out',
              isOpen && 'rotate-90',
            )}
          />
          <FolderIcon aria-hidden="true" className="size-4 shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate text-body text-ink">{folder.name}</span>
          <span
            className={clsx(
              'min-w-7 shrink-0 text-right text-small text-muted tabular-nums transition-opacity duration-150 ease-out',
              'group-hover:opacity-0 group-focus-within:opacity-0',
              menuOpen && 'opacity-0',
            )}
          >
            {node.total || ''}
          </span>
        </button>
        <div
          className={clsx(
            'absolute right-0.5 top-0.5 transition-opacity duration-150 ease-out',
            'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
            menuOpen && 'opacity-100',
          )}
        >
          <MoreMenu size="sm" open={menuOpen} onOpenChange={setMenuOpen} className="min-w-[180px]">
            <MenuItem onSelect={() => actions.onNewFolder(folder)}>New folder inside…</MenuItem>
            <MenuItem onSelect={() => actions.onRename(folder)}>Rename…</MenuItem>
            <MenuItem onSelect={() => actions.onMove(folder)}>Move to…</MenuItem>
            <MenuSeparator />
            <MenuItem destructive onSelect={() => actions.onDelete(folder)}>
              Delete folder…
            </MenuItem>
          </MoreMenu>
        </div>
      </div>
      {children}
    </li>
  );
}

// ---------------------------------------------------------------------------------------------
// View options: group and sort

export function ViewOptionsMenu({ value, onChange }: { value: ViewOptions; onChange: (value: ViewOptions) => void }) {
  const item = (selected: boolean, label: string, onSelect: () => void) => (
    <MenuItem
      key={label}
      role="menuitemradio"
      aria-checked={selected}
      onSelect={onSelect}
      icon={<Check aria-hidden="true" className={clsx(!selected && 'invisible')} />}
    >
      {label}
    </MenuItem>
  );
  return (
    <Menu
      align="end"
      aria-label="View options"
      className="min-w-[180px]"
      trigger={
        <IconButton label="View options" size="sm">
          <ListFilter aria-hidden="true" />
        </IconButton>
      }
    >
      <p className="px-2.5 pb-1 pt-1.5 text-small font-medium text-muted">Group by</p>
      {(Object.keys(GROUP_LABELS) as GroupBy[]).map((groupBy) =>
        item(value.groupBy === groupBy, GROUP_LABELS[groupBy], () => onChange({ ...value, groupBy })),
      )}
      <MenuSeparator />
      <p className="px-2.5 pb-1 pt-1.5 text-small font-medium text-muted">Sort by</p>
      {(Object.keys(SORT_LABELS) as SortBy[]).map((sortBy) =>
        item(value.sortBy === sortBy, SORT_LABELS[sortBy], () => onChange({ ...value, sortBy })),
      )}
    </Menu>
  );
}

// ---------------------------------------------------------------------------------------------
// Dialogs

/** Name a new folder or rename one. Mounted only while open, so the text is selected on open. */
export function FolderNameDialog({
  open,
  title,
  initialName,
  confirmLabel,
  busy,
  error,
  onSave,
  onCancel,
}: {
  open: boolean;
  title: string;
  initialName: string;
  confirmLabel: string;
  busy: boolean;
  error: string | null;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <DialogContent className="max-w-[400px]" showCloseButton={false}>
        {open && (
          <FolderNameForm
            title={title}
            initialName={initialName}
            confirmLabel={confirmLabel}
            busy={busy}
            error={error}
            onSave={onSave}
            onCancel={onCancel}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function FolderNameForm({
  title,
  initialName,
  confirmLabel,
  busy,
  error,
  onSave,
  onCancel,
}: {
  title: string;
  initialName: string;
  confirmLabel: string;
  busy: boolean;
  error: string | null;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialName);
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
        if (value.trim()) onSave(value);
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <div className="grid gap-1.5">
        <Label htmlFor="folder-name">Name</Label>
        <Input
          ref={inputRef}
          id="folder-name"
          value={value}
          maxLength={80}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Folder"
          disabled={busy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'folder-name-error' : undefined}
        />
        {error && (
          <p id="folder-name-error" className="text-small text-rec">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !value.trim()} aria-busy={busy || undefined}>
          {busy ? <Spinner size={14} className="text-current" /> : null}
          {confirmLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Choose where a meeting or folder goes: a folder, or no folder (the top level). */
export function MoveDialog({
  target,
  folders,
  busy,
  onMove,
  onCancel,
}: {
  /** What is being moved; null closes the dialog. */
  target: { kind: 'meeting' | 'folder'; id: string; name: string; currentFolderId: string | null } | null;
  folders: Folder[];
  busy: boolean;
  onMove: (folderId: string | null) => void;
  onCancel: () => void;
}) {
  const choices = target ? folderChoices(folders, target.kind === 'folder' ? target.id : undefined) : [];
  const option = (id: string | null, label: string, depth: number) => {
    const current = target?.currentFolderId === id;
    return (
      <li key={id ?? 'top'}>
        <button
          type="button"
          disabled={busy || current}
          onClick={() => onMove(id)}
          className={clsx(
            'flex h-8 w-full min-w-0 items-center gap-2 rounded-control pr-2.5 text-left text-body text-ink',
            'transition-colors duration-150 ease-out hover:bg-fill disabled:pointer-events-none',
          )}
          style={{ paddingLeft: 10 + depth * 16 }}
        >
          {id ? (
            <FolderIcon aria-hidden="true" className="size-4 shrink-0 text-muted" />
          ) : (
            <FolderInput aria-hidden="true" className="size-4 shrink-0 text-muted" />
          )}
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {current && <span className="shrink-0 text-small text-muted">Current</span>}
        </button>
      </li>
    );
  };
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <DialogContent className="max-w-[400px]" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="truncate">Move “{target?.name || 'Untitled'}”</DialogTitle>
        </DialogHeader>
        <ul className="custom-scrollbar -mx-1 flex max-h-[320px] flex-col gap-px overflow-y-auto px-1">
          {option(null, 'No folder', 0)}
          {choices.map((choice) => option(choice.id, choice.name, choice.depth))}
        </ul>
        {choices.length === 0 && (
          <p className="text-small text-muted">No folders yet. Use New folder in the sidebar to make one.</p>
        )}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
