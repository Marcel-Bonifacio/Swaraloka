/**
 * Readable text for a rejected native command. Tauri rejects with plain strings, so an
 * `instanceof Error` check alone would always fall back to the generic text.
 */
export function errorText(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
