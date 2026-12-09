/**
 * macOS check for onboarding.
 *
 * The old code tried `@tauri-apps/plugin-os` first, but that plugin is not registered in the
 * Rust app, so the call always threw and the user-agent fallback below is what actually ran.
 * We keep only that fallback (same test: the user agent contains "Mac").
 */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return navigator.userAgent.includes('Mac');
}
