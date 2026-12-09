// Webhooks: types and the checks the Settings page runs before saving.

export interface Webhook {
  id: string;
  url: string;
  enabled: boolean;
  include_summary: boolean;
  created_at: string;
  last_status: string | null;
  last_attempt_at: string | null;
}

export interface NewWebhook {
  webhook: Webhook;
  secret: string;
}

export const MAX_WEBHOOKS = 10;

/** localhost, any 127.x.x.x address, or ::1. */
const isThisComputer = (hostname: string) =>
  hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname);

/** Why an address can't be used, or null when it can. The app checks again before saving. */
export function webhookUrlProblem(raw: string): string | null {
  const value = raw.trim();
  if (!value) return 'Enter an address.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'That is not a valid address.';
  }
  if (url.username || url.password) return "The address can't contain a user name or password.";
  if (url.protocol === 'https:') return url.hostname ? null : 'The address needs a host name.';
  if (url.protocol === 'http:') {
    return isThisComputer(url.hostname.toLowerCase())
      ? null
      : 'Use an https:// address. http:// is only allowed for localhost.';
  }
  return 'The address must start with https://.';
}

/** The address without its query, so a token in the query is not left on screen. */
export function displayUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}${url.search ? '?…' : ''}`;
  } catch {
    return raw;
  }
}

/** "Delivered", "Not delivered (404)", "Not delivered: Couldn't connect" or nothing yet. */
export function lastDeliveryText(status: string | null): string | null {
  if (!status) return null;
  if (/^\d{3}$/.test(status)) {
    return status.startsWith('2') ? 'Last delivery succeeded' : `Last delivery failed (${status})`;
  }
  return `Last delivery failed: ${status.toLowerCase()}`;
}
