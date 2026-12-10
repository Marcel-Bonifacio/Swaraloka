/**
 * API keys live in the system keychain. The web view sends a newly typed key to Rust once,
 * when saving, and otherwise only knows whether a key is saved.
 */

interface KeyFields {
  provider: string;
  apiKey?: string | null;
  hasApiKey?: boolean;
  customOpenAIApiKey?: string | null;
  customOpenAIHasApiKey?: boolean;
}

/** The config with any typed key dropped, for keeping in state or sending to other views. */
export function withoutKeys<T extends KeyFields>(config: T): T {
  return {
    ...config,
    apiKey: null,
    hasApiKey: Boolean(config.hasApiKey || config.apiKey?.trim()),
    customOpenAIApiKey: null,
    customOpenAIHasApiKey: Boolean(config.customOpenAIHasApiKey || config.customOpenAIApiKey?.trim()),
  };
}
