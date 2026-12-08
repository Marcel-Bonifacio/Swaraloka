import { useEffect, useId, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Segmented } from '@/components/ui/segmented';
import { SettingsRow } from '@/components/molecules/settings-section';

export interface BackendInfo {
  id: string;
  name: string;
  description: string;
}

interface AudioBackendSelectorProps {
  currentBackend?: string;
  onBackendChange?: (backend: string) => void;
  disabled?: boolean;
}

// ScreenCaptureKit is listed by the backend but cannot be selected.
const UNSELECTABLE_BACKEND = 'screencapturekit';

export function AudioBackendSelector({
  currentBackend: propBackend,
  onBackendChange,
  disabled = false,
}: AudioBackendSelectorProps) {
  const [backends, setBackends] = useState<BackendInfo[]>([]);
  const [currentBackend, setCurrentBackend] = useState<string>('coreaudio');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const labelId = useId();

  // Load available backends and the current selection.
  useEffect(() => {
    const loadBackends = async () => {
      try {
        setLoading(true);
        setError(null);
        setErrorDetail(null);

        const backendInfo = await invoke<BackendInfo[]>('get_audio_backend_info');
        setBackends(Array.isArray(backendInfo) ? backendInfo : []);

        if (!propBackend) {
          const current = await invoke<string>('get_current_audio_backend');
          if (typeof current === 'string') setCurrentBackend(current);
        } else {
          setCurrentBackend(propBackend);
        }
      } catch (err) {
        console.error('Failed to load audio backends:', err);
        setError("Couldn't load the capture methods.");
      } finally {
        setLoading(false);
      }
    };

    loadBackends();
  }, [propBackend]);

  const handleBackendChange = async (backendId: string) => {
    try {
      setError(null);
      setErrorDetail(null);
      await invoke('set_audio_backend', { backend: backendId });
      setCurrentBackend(backendId);
      onBackendChange?.(backendId);
    } catch (err) {
      console.error('Failed to set audio backend:', err);
      setError("Couldn't change the capture method. Try again.");
      // The native error explains what to fix (for example a missing permission).
      if (typeof err === 'string' && err.trim()) setErrorDetail(err);
    }
  };

  if (loading) {
    // A static placeholder row inside the device group (no pulsing: only the recording dot pulses).
    return <div className="min-h-11" aria-hidden="true" />;
  }

  // Only worth showing when there is a choice.
  if (backends.length <= 1) {
    return null;
  }

  const active = backends.find((backend) => backend.id === currentBackend);

  return (
    <SettingsRow
      label={<span id={labelId}>System audio capture</span>}
      description={
        <>
          {active?.description ? `${active.description.trim().replace(/\.*$/, '')}. ` : ''}
          Applies to system audio in new recordings. The microphone always uses the default method.
          {error ? (
            <span role="alert" className="mt-1 block text-rec">
              {error}
              {errorDetail ? <span className="mt-0.5 block text-muted">{errorDetail}</span> : null}
            </span>
          ) : null}
        </>
      }
      control={
        <Segmented
          aria-labelledby={labelId}
          size="sm"
          value={currentBackend}
          onChange={(backendId) => void handleBackendChange(backendId)}
          disabled={disabled}
          options={backends.map((backend) => {
            const unselectable = backend.id === UNSELECTABLE_BACKEND;
            return {
              value: backend.id,
              label: backend.name,
              disabled: unselectable,
              title: unselectable ? `${backend.name} isn't available` : backend.description,
            };
          })}
        />
      }
    />
  );
}
