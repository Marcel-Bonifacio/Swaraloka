interface ConfidenceIndicatorProps {
  confidence: number;
  showIndicator?: boolean;
}

/** Confidence bands used by the transcript views. */
export function confidenceLabel(conf: number): string {
  if (conf >= 0.8) return 'High confidence';
  if (conf >= 0.7) return 'Good confidence';
  if (conf >= 0.4) return 'Medium confidence';
  return 'Low confidence';
}

/**
 * Orange mark for segments the engine was unsure of. Confident segments get no mark (the
 * transcript views render the indicator only below 0.7), so the rows stay monochrome.
 */
function confidenceColor(conf: number): string {
  return conf >= 0.4 ? 'bg-warn/70' : 'bg-warn';
}

/** Small status mark showing how confident the transcription engine was for a segment. */
export const ConfidenceIndicator: React.FC<ConfidenceIndicatorProps> = ({
  confidence,
  showIndicator = true,
}) => {
  if (!showIndicator) return null;

  const percent = (confidence * 100).toFixed(0);
  const label = confidenceLabel(confidence);

  return (
    <span
      className="inline-flex items-center"
      title={`${label} (${percent}%)`}
      aria-label={`Transcription confidence ${percent}%`}
      role="img"
    >
      <span className={`size-1.5 rounded-full ${confidenceColor(confidence)}`} />
    </span>
  );
};
