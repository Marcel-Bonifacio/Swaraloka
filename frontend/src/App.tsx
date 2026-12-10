import { Component, lazy, Suspense, useCallback, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import Sidebar from '@/components/Sidebar';
import { SidebarProvider } from '@/components/Sidebar/SidebarProvider';
import MainContent from '@/components/MainContent';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/toaster';
import { Spinner } from '@/components/ui/spinner';
import { RecordingStateProvider } from '@/contexts/RecordingStateContext';
import { OllamaDownloadProvider } from '@/contexts/OllamaDownloadContext';
import { TranscriptProvider } from '@/contexts/TranscriptContext';
import { ConfigProvider, useConfig } from '@/contexts/ConfigContext';
import { OnboardingProvider } from '@/contexts/OnboardingContext';
import { loadBetaFeatures } from '@/types/betaFeatures';
import { DownloadProgressToastProvider } from '@/components/shared/DownloadProgressToast';
import { MemoryPressureNotice } from '@/components/shared/MemoryPressureNotice';
import { MeetingDetectionPrompt } from '@/components/MeetingDetection/MeetingDetectionPrompt';
import { RecordingPostProcessingProvider } from '@/contexts/RecordingPostProcessingProvider';
import { ImportDropOverlay } from '@/components/ImportAudio/ImportDropOverlay';
import { ImportDialogProvider } from '@/contexts/ImportDialogContext';
import { isAudioExtension, getAudioFormatsDisplayList } from '@/constants/audioFormats';
import { usePathname } from '@/lib/navigation';
import { Button } from '@/components/ui/button';
import Home from '@/app/page';
import MeetingDetails from '@/app/meeting-details/page';

// Lazy chunks: settings, Ask, import and onboarding are not needed for the first paint.
const SettingsPage = lazy(() => import('@/app/settings/page'));
const ActionsPage = lazy(() => import('@/app/actions/page'));
const CalendarPage = lazy(() => import('@/app/calendar/page'));
const AskPage = lazy(() => import('@/app/ask/page'));
const ImportAudioDialog = lazy(() =>
  import('@/components/ImportAudio/ImportAudioDialog').then((m) => ({ default: m.ImportAudioDialog })),
);
const OnboardingFlow = lazy(() =>
  import('@/components/onboarding/OnboardingFlow').then((m) => ({ default: m.OnboardingFlow })),
);

function ChunkFallback() {
  return (
    <div className="flex h-full min-h-[50vh] w-full items-center justify-center">
      <Spinner size={20} label="Loading" />
    </div>
  );
}

/** Keeps the sidebar usable when a page throws while rendering; reset by changing route. */
class RouteErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('[App] Page failed to render:', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <h1 className="text-headline text-ink">Couldn't show this page</h1>
        <p className="max-w-sm text-body text-muted">Reload the window to try again.</p>
        <Button className="mt-2" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    );
  }
}

/** Route switch. Unknown paths (including the old /notes/<id>) render Home. */
function Routes() {
  const pathname = usePathname();
  const path = pathname.replace(/\/+$/, '') || '/';
  let page: ReactNode;
  switch (path) {
    case '/meeting-details':
      page = <MeetingDetails />;
      break;
    case '/settings':
      page = <SettingsPage />;
      break;
    case '/actions':
      page = <ActionsPage />;
      break;
    case '/calendar':
      page = <CalendarPage />;
      break;
    case '/ask':
      page = <AskPage />;
      break;
    default:
      page = <Home />;
  }
  // Keyed by path: a page remounts when the route changes, but not when only the query changes.
  return (
    <RouteErrorBoundary key={path}>
      <Suspense fallback={<ChunkFallback />}>{page}</Suspense>
    </RouteErrorBoundary>
  );
}

// Module-level component: a stable type across App re-renders, so it never remounts.
function ConditionalImportDialog({
  showImportDialog,
  handleImportDialogClose,
  importFilePath,
}: {
  showImportDialog: boolean;
  handleImportDialogClose: (open: boolean) => void;
  importFilePath: string | null;
}) {
  const { betaFeatures } = useConfig();
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (showImportDialog) setLoaded(true);
  }, [showImportDialog]);

  // Only mount ImportAudioDialog (and its hooks/listeners) when the feature is enabled
  if (!betaFeatures.importAndRetranscribe) {
    return null;
  }

  // Load the import dialog chunk the first time it is opened.
  if (!showImportDialog && !loaded) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <ImportAudioDialog
        open={showImportDialog}
        onOpenChange={handleImportDialogClose}
        preselectedFile={importFilePath}
      />
    </Suspense>
  );
}

export default function App() {
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [, setOnboardingCompleted] = useState(false);
  // False until get_onboarding_status answers, so the shell does not flash before onboarding.
  const [onboardingChecked, setOnboardingChecked] = useState(false);

  // Import audio state
  const [showDropOverlay, setShowDropOverlay] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [importFilePath, setImportFilePath] = useState<string | null>(null);

  useEffect(() => {
    // Check onboarding status first
    invoke<{ completed: boolean } | null>('get_onboarding_status')
      .then((status) => {
        const isComplete = status?.completed ?? false;
        setOnboardingCompleted(isComplete);

        if (!isComplete) {
          console.log('[Layout] Onboarding not completed, showing onboarding flow');
          setShowOnboarding(true);
        } else {
          console.log('[Layout] Onboarding completed, showing main app');
        }
      })
      .catch((error) => {
        console.error('[Layout] Failed to check onboarding status:', error);
        // Default to showing onboarding if we can't check
        setShowOnboarding(true);
        setOnboardingCompleted(false);
      })
      .finally(() => setOnboardingChecked(true));
  }, []);

  // Disable context menu in production
  useEffect(() => {
    if (import.meta.env.PROD) {
      const handleContextMenu = (e: MouseEvent) => e.preventDefault();
      document.addEventListener('contextmenu', handleContextMenu);
      return () => document.removeEventListener('contextmenu', handleContextMenu);
    }
  }, []);

  useEffect(() => {
    // Listen for tray recording toggle request
    const unlisten = listen('request-recording-toggle', () => {
      console.log('[Layout] Received request-recording-toggle from tray');

      if (showOnboarding) {
        toast.error('Finish setup to start recording.');
      } else {
        // If in main app, forward to useRecordingStart via window event
        console.log('[Layout] Forwarding to start-recording-from-sidebar');
        window.dispatchEvent(new CustomEvent('start-recording-from-sidebar'));
      }
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [showOnboarding]);

  // Handle file drop for audio import
  const handleFileDrop = useCallback((paths: string[]) => {
    // Beta flags are read from localStorage directly (this runs outside ConfigProvider)
    const betaFeatures = loadBetaFeatures();

    if (!betaFeatures.importAndRetranscribe) {
      toast.error('Import audio is turned off.', {
        description: 'Turn it on in Settings.',
      });
      return;
    }

    // Find the first audio file
    const audioFile = paths.find((p) => {
      const ext = p.split('.').pop()?.toLowerCase();
      return !!ext && isAudioExtension(ext);
    });

    if (audioFile) {
      console.log('[Layout] Audio file dropped:', audioFile);
      setImportFilePath(audioFile);
      setShowImportDialog(true);
    } else if (paths.length > 0) {
      toast.error("Couldn't import this file.", {
        description: `Supported formats: ${getAudioFormatsDisplayList()}.`,
      });
    }
  }, []);

  // Listen for drag-drop events
  useEffect(() => {
    if (showOnboarding) return; // Don't handle drops during onboarding

    const unlisteners: UnlistenFn[] = [];
    const cleanedUpRef = { current: false };

    const setupListeners = async () => {
      // Drag enter/over - show overlay only if beta feature is enabled
      // Drags that start in the app (a meeting onto a folder) carry no file paths; ignore them.
      const unlistenDragEnter = await listen<{ paths?: string[] }>('tauri://drag-enter', (event) => {
        if (event.payload?.paths?.length && loadBetaFeatures().importAndRetranscribe) {
          setShowDropOverlay(true);
        }
      });
      if (cleanedUpRef.current) {
        unlistenDragEnter();
        return;
      }
      unlisteners.push(unlistenDragEnter);

      // Drag leave - hide overlay
      const unlistenDragLeave = await listen('tauri://drag-leave', () => {
        setShowDropOverlay(false);
      });
      if (cleanedUpRef.current) {
        unlistenDragLeave();
        unlisteners.forEach((u) => u());
        return;
      }
      unlisteners.push(unlistenDragLeave);

      // Drop - process files
      const unlistenDrop = await listen<{ paths?: string[] }>('tauri://drag-drop', (event) => {
        setShowDropOverlay(false);
        if (event.payload?.paths?.length) handleFileDrop(event.payload.paths);
      });
      if (cleanedUpRef.current) {
        unlistenDrop();
        unlisteners.forEach((u) => u());
        return;
      }
      unlisteners.push(unlistenDrop);
    };

    setupListeners();

    return () => {
      cleanedUpRef.current = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [showOnboarding, handleFileDrop]);

  // Handle import dialog close
  const handleImportDialogClose = useCallback((open: boolean) => {
    setShowImportDialog(open);
    if (!open) {
      setImportFilePath(null);
    }
  }, []);

  // Handler for ImportDialogProvider - opens import dialog from any child component
  const handleOpenImportDialog = useCallback((filePath?: string | null) => {
    setImportFilePath(filePath ?? null);
    setShowImportDialog(true);
  }, []);

  const handleOnboardingComplete = () => {
    console.log('[Layout] Onboarding completed, reloading app');
    setShowOnboarding(false);
    setOnboardingCompleted(true);
    // Reload the window so all state is fresh
    window.location.reload();
  };

  return (
    <>
      <RecordingStateProvider>
        <TranscriptProvider>
          <ConfigProvider>
            <OllamaDownloadProvider>
              <OnboardingProvider>
                <SidebarProvider>
                  <TooltipProvider>
                    <RecordingPostProcessingProvider>
                      <ImportDialogProvider onOpen={handleOpenImportDialog}>
                        {/* Download progress toast provider - listens for background downloads */}
                        <DownloadProgressToastProvider />
                        <MemoryPressureNotice />

                        {/* Show onboarding or main app */}
                        {!onboardingChecked ? (
                          <div className="h-full bg-canvas" aria-busy="true" />
                        ) : showOnboarding ? (
                          <Suspense fallback={<ChunkFallback />}>
                            <OnboardingFlow onComplete={handleOnboardingComplete} />
                          </Suspense>
                        ) : (
                          // Inset layout: the sidebar sits on the grey canvas; MainContent renders the
                          // routed page inside one rounded --bg panel inset 8px from the window edges.
                          <div className="flex h-full min-h-0 overflow-hidden bg-canvas text-text">
                            <MeetingDetectionPrompt />
                            <Sidebar />
                            <MainContent>
                              <Routes />
                            </MainContent>
                          </div>
                        )}
                        {/* Import audio overlay and dialog */}
                        <ImportDropOverlay visible={showDropOverlay} />
                        <ConditionalImportDialog
                          showImportDialog={showImportDialog}
                          handleImportDialogClose={handleImportDialogClose}
                          importFilePath={importFilePath}
                        />
                      </ImportDialogProvider>
                    </RecordingPostProcessingProvider>
                  </TooltipProvider>
                </SidebarProvider>
              </OnboardingProvider>
            </OllamaDownloadProvider>
          </ConfigProvider>
        </TranscriptProvider>
      </RecordingStateProvider>

      <Toaster />
    </>
  );
}
