import { useEffect, useState } from 'react';
import { AudioBackendSelector } from './AudioBackendSelector';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button, textLinkClasses } from '@/components/ui/button';
import { SettingsGroup, SettingsRow } from '@/components/molecules/settings-section';
import {
  AudioDevice,
  SelectedDevices,
  decodeDeviceOption,
  deviceLabel,
  encodeDeviceOption,
  fetchAudioDevices,
  isDeviceAvailable,
  cachedDeviceLabel,
} from '@/lib/audioDevices';

export type { AudioDevice, SelectedDevices };

interface DeviceSelectionProps {
  selectedDevices: SelectedDevices;
  onDeviceChange: (devices: SelectedDevices) => void;
  disabled?: boolean;
}

interface DeviceFieldProps {
  id: string;
  label: string;
  description: string;
  type: AudioDevice['device_type'];
  defaultLabel: string;
  placeholder: string;
  emptyText: string;
  value: string | null;
  devices: AudioDevice[];
  disabled: boolean;
  onChange: (id: string | null) => void;
}

function DeviceField({
  id,
  label,
  description,
  type,
  defaultLabel,
  placeholder,
  emptyText,
  value,
  devices,
  disabled,
  onChange,
}: DeviceFieldProps) {
  const options = devices.filter((device) => device.device_type === type);
  // A saved device that is not connected stays selected (and visible) until the user picks another.
  const savedButMissing = value !== null && !isDeviceAvailable(devices, type, value);
  const descriptionId = `${id}-description`;

  return (
    <SettingsRow
      label={label}
      htmlFor={id}
      description={
        <span id={descriptionId}>
          {savedButMissing
            ? "This device isn't connected. Choose another one."
            : options.length === 0
              ? emptyText
              : description}
        </span>
      }
      control={
        <Select
          value={encodeDeviceOption(value)}
          onValueChange={(optionValue) => {
            const deviceName = decodeDeviceOption(optionValue);
            if (deviceName === undefined) return;
            onChange(deviceName);
          }}
          disabled={disabled}
        >
          <SelectTrigger
            id={id}
            className="w-52"
            aria-describedby={descriptionId}
            aria-invalid={savedButMissing || undefined}
          >
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={encodeDeviceOption(null)}>{defaultLabel}</SelectItem>
            {savedButMissing && (
              <SelectItem value={encodeDeviceOption(value)}>{`${cachedDeviceLabel(value)} (not connected)`}</SelectItem>
            )}
            {options.map((device) => (
              <SelectItem key={device.name} value={encodeDeviceOption(device.name)}>
                {deviceLabel(device)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  );
}

/** "System Settings" on macOS, "Settings" elsewhere. */
function systemSettingsName(): string {
  return typeof navigator !== 'undefined' && navigator.userAgent?.toLowerCase().includes('mac')
    ? 'System Settings'
    : 'Settings';
}

export function DeviceSelection({ selectedDevices, onDeviceChange, disabled = false }: DeviceSelectionProps) {
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const fetchDevices = async () => {
    try {
      setError(null);
      setDevices(await fetchAudioDevices());
    } catch (err) {
      console.error('Failed to fetch audio devices:', err);
      setError(`Couldn't load audio devices. Check your sound settings in ${systemSettingsName()}.`);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchDevices();
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    await fetchDevices();
  };

  if (loading) {
    return (
      <div className="grouped-list h-[104px]" aria-busy="true" aria-label="Loading audio devices" />
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {error && (
        <p role="alert" className="px-1 text-small text-rec">
          {error}{' '}
          <button
            type="button"
            onClick={handleRefresh}
            className={textLinkClasses}
          >
            Try again
          </button>
        </p>
      )}

      <SettingsGroup>
        <DeviceField
          id="mic-selection"
          label="Microphone"
          description="Records your voice and the room."
          type="Input"
          defaultLabel="Default microphone"
          placeholder="Choose a microphone"
          emptyText="No microphones found."
          value={selectedDevices.micDevice}
          devices={devices}
          disabled={disabled}
          onChange={(micDevice) => onDeviceChange({ ...selectedDevices, micDevice })}
        />

        <DeviceField
          id="system-selection"
          label="System audio"
          description="Records sound from this computer, such as the other people in a call."
          type="Output"
          defaultLabel="Default system audio"
          placeholder="Choose system audio"
          emptyText="No system audio devices found."
          value={selectedDevices.systemDevice}
          devices={devices}
          disabled={disabled}
          onChange={(systemDevice) => onDeviceChange({ ...selectedDevices, systemDevice })}
        />

        {/* A third row when the system offers more than one capture method (macOS). */}
        {!disabled && <AudioBackendSelector disabled={disabled} />}
      </SettingsGroup>

      <div className="flex justify-end">
        <Button variant="plain" size="sm" onClick={handleRefresh} disabled={refreshing || disabled}>
          {refreshing ? 'Refreshing…' : 'Refresh devices'}
        </Button>
      </div>
    </div>
  );
}
