import { useId } from 'react';
import { Switch } from '@/components/ui/switch';
import { SettingsRow, SettingsSection } from '@/components/molecules/settings-section';
import { useConfig } from '@/contexts/ConfigContext';
import { BetaFeatureKey, BETA_FEATURE_NAMES, BETA_FEATURE_DESCRIPTIONS } from '@/types/betaFeatures';

// Display order of the experimental features (stored as "beta features").
const FEATURE_ORDER: BetaFeatureKey[] = ['importAndRetranscribe'];

/** General > Experimental: switches for features still in testing. */
export function BetaSettings() {
  const { betaFeatures, toggleBetaFeature } = useConfig();
  const baseId = useId();

  return (
    <SettingsSection
      title="Experimental"
      description="Features still in testing. Turning one off hides it and doesn't change your meetings."
    >
      {FEATURE_ORDER.map((featureKey) => {
        const id = `${baseId}-${featureKey}`;
        return (
          <SettingsRow
            key={featureKey}
            htmlFor={id}
            title={BETA_FEATURE_NAMES[featureKey]}
            description={BETA_FEATURE_DESCRIPTIONS[featureKey]}
            control={
              <Switch
                id={id}
                checked={betaFeatures[featureKey]}
                onCheckedChange={(checked) => toggleBetaFeature(featureKey, checked)}
              />
            }
          />
        );
      })}
    </SettingsSection>
  );
}
