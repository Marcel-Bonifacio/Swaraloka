import type { CSSProperties, ReactNode } from 'react';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { SIDEBAR_COLLAPSED_WIDTH, SIDEBAR_WIDTH } from '@/components/Sidebar';

interface MainContentProps {
  children: ReactNode;
}

/** Gap in px between the main panel and the window's top, right and bottom edges. */
export const MAIN_PANEL_INSET = 8;

/**
 * The page area next to the sidebar: one inset rounded panel (`.main-panel`, --bg) on the grey
 * canvas, 8px from the window's top, right and bottom edges. The sidebar is a flex sibling, so
 * this area resizes with it. `--sidebar-w` holds the current sidebar width for fixed-position
 * page elements (for example `left: var(--sidebar-w)`).
 */
export default function MainContent({ children }: MainContentProps) {
  const { isCollapsed } = useSidebar();
  const style = {
    '--sidebar-w': `${isCollapsed ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_WIDTH}px`,
    padding: `${MAIN_PANEL_INSET}px ${MAIN_PANEL_INSET}px ${MAIN_PANEL_INSET}px 0`,
  } as CSSProperties;

  return (
    <main id="main-content" style={style} className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
      <div className="main-panel relative flex min-h-0 w-full min-w-0 max-w-full flex-1 flex-col overflow-hidden text-text">
        {children}
      </div>
    </main>
  );
}
