import { useState, useEffect, useRef, useId, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { clsx } from 'clsx';
import { toast } from 'sonner';
import { Check, ChevronsUpDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, SearchInput } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/select';
import { Progress } from '@/components/ui/progress';
import { MenuItem, MoreMenu } from '@/components/ui/menu';
import { Spinner } from '@/components/ui/spinner';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { SecretInput } from '@/components/molecules/secret-input';
import { SettingsGroup, SettingsRow } from '@/components/molecules/settings-section';
import { ModelListSkeleton } from '@/components/molecules/model-list';
import { errorText } from '@/components/molecules/error-text';
import { BuiltInModelManager } from '@/components/BuiltInModelManager';
import { useOllamaDownload } from '@/contexts/OllamaDownloadContext';
import { useConfig } from '@/contexts/ConfigContext';
import { isOllamaNotInstalledError } from '@/lib/utils';
import { withoutKeys } from '@/lib/apiKeys';

export interface ModelConfig {
  provider: 'ollama' | 'groq' | 'claude' | 'openai' | 'openrouter' | 'builtin-ai' | 'custom-openai';
  model: string;
  whisperModel: string;
  /** A newly typed key on its way to being saved; empty in loaded configs. */
  apiKey?: string | null;
  /** Whether a key is saved in the system keychain for `provider`. */
  hasApiKey?: boolean;
  ollamaEndpoint?: string | null;
  // Custom OpenAI fields
  customOpenAIEndpoint?: string | null;
  customOpenAIModel?: string | null;
  customOpenAIApiKey?: string | null;
  customOpenAIHasApiKey?: boolean;
  maxTokens?: number | null;
  temperature?: number | null;
  topP?: number | null;
}

interface OllamaModel {
  name: string;
  id: string;
  size: string;
  modified: string;
}

interface OpenRouterModel {
  id: string;
  name: string;
  context_length?: number;
  prompt_price?: string;
  completion_price?: string;
}

interface OpenAIModel {
  id: string;
}

interface AnthropicModel {
  id: string;
  display_name?: string;
}

interface GroqModel {
  id: string;
  owned_by?: string;
}

// Fallback models for when API fetch fails or no API key provided
const OPENAI_FALLBACK_MODELS = [
  'gpt-4o',
  'gpt-4o-mini',
  'gpt-4-turbo',
  'gpt-4',
  'gpt-3.5-turbo',
  'o1',
  'o1-mini',
  'o3',
  'o3-mini',
];

const CLAUDE_FALLBACK_MODELS = [
  'claude-sonnet-4-5-20250929',
  'claude-haiku-4-5-20251001',
  'claude-opus-4-5-20251101',
  'claude-3-5-sonnet-latest',
];

const GROQ_FALLBACK_MODELS = [
  'llama-3.3-70b-versatile',
  'llama-3.1-70b-versatile',
  'mixtral-8x7b-32768',
  'gemma2-9b-it',
];

interface ModelSettingsModalProps {
  modelConfig: ModelConfig;
  setModelConfig: (config: ModelConfig | ((prev: ModelConfig) => ModelConfig)) => void;
  onSave: (config: ModelConfig) => void;
  skipInitialFetch?: boolean; // Optional: skip fetching config from backend if parent manages it
  layout?: 'inline' | 'dialog';
  /** When set (dialog use), a Cancel button sits left of Save. */
  onCancel?: () => void;
}

const RECOMMENDED_OLLAMA_MODEL = 'gemma3:1b';

const PROVIDER_OPTIONS: { value: ModelConfig['provider']; label: string }[] = [
  { value: 'builtin-ai', label: 'Built-in' },
  { value: 'claude', label: 'Anthropic' },
  { value: 'custom-openai', label: 'OpenAI-compatible server' },
  { value: 'groq', label: 'Groq' },
  { value: 'ollama', label: 'Ollama' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'openrouter', label: 'OpenRouter' },
];

const CLOUD_PROVIDER_NAMES: Partial<Record<ModelConfig['provider'], string>> = {
  claude: 'Anthropic',
  groq: 'Groq',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
};

async function openOllamaDownload() {
  try {
    await invoke('open_external_url', { url: 'https://ollama.com/download' });
  } catch (error) {
    console.error('Failed to open Ollama download page:', error);
    toast.error("Couldn't open the Ollama website. Check your default browser.");
  }
}

export function ModelSettingsModal({
  modelConfig: propsModelConfig,
  setModelConfig: propsSetModelConfig,
  onSave,
  skipInitialFetch = false,
  layout = 'inline',
  onCancel,
}: ModelSettingsModalProps) {
  // Use ConfigContext if available, fallback to props for backward compatibility
  const configContext = useConfig();
  const modelConfig = configContext?.modelConfig || propsModelConfig;
  const setModelConfig = configContext?.setModelConfig || propsSetModelConfig;
  const savedApiKeys = configContext?.savedApiKeys;
  const markApiKeySaved = configContext?.markApiKeySaved;

  // Picks write straight to the live config. In dialog use (onCancel set), closing
  // without saving (Cancel, Escape, clicking outside) puts back the config from open.
  const configOnOpen = useRef<ModelConfig>(modelConfig);
  const setModelConfigRef = useRef(setModelConfig);
  setModelConfigRef.current = setModelConfig;
  const restoreConfigOnOpen = () => setModelConfigRef.current(configOnOpen.current);
  const hasCancel = !!onCancel;
  useEffect(() => {
    if (!hasCancel) return;
    return restoreConfigOnOpen;
  }, [hasCancel]);
  const handleCancel = () => {
    restoreConfigOnOpen();
    onCancel?.();
  };

  const [models, setModels] = useState<OllamaModel[]>([]);
  const [error, setError] = useState<string>('');
  // A newly typed key. Saved keys stay in the system keychain and never come back here.
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [isApiKeyLocked, setIsApiKeyLocked] = useState<boolean>(false);
  const [openRouterModels, setOpenRouterModels] = useState<OpenRouterModel[]>([]);
  const [openRouterError, setOpenRouterError] = useState<string>('');
  const [isLoadingOpenRouter, setIsLoadingOpenRouter] = useState<boolean>(false);
  const [ollamaEndpoint, setOllamaEndpoint] = useState<string>(modelConfig.ollamaEndpoint || '');
  const [isLoadingOllama, setIsLoadingOllama] = useState<boolean>(false);
  const [lastFetchedEndpoint, setLastFetchedEndpoint] = useState<string>(modelConfig.ollamaEndpoint || '');
  const [endpointValidationState, setEndpointValidationState] = useState<'valid' | 'invalid' | 'none'>('none');
  const [hasAutoFetched, setHasAutoFetched] = useState<boolean>(false);
  const hasSyncedFromParent = useRef<boolean>(false);
  const hasLoadedInitialConfig = useRef<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isEndpointSectionCollapsed, setIsEndpointSectionCollapsed] = useState<boolean>(true); // Collapsed by default
  const [ollamaNotInstalled, setOllamaNotInstalled] = useState<boolean>(false); // Track if Ollama is not installed

  // Custom OpenAI state
  const [customOpenAIEndpoint, setCustomOpenAIEndpoint] = useState<string>(modelConfig.customOpenAIEndpoint || '');
  const [customOpenAIModel, setCustomOpenAIModel] = useState<string>(modelConfig.customOpenAIModel || '');
  const [customOpenAIApiKey, setCustomOpenAIApiKey] = useState<string>('');
  const [customKeySaved, setCustomKeySaved] = useState<boolean>(Boolean(modelConfig.customOpenAIHasApiKey));
  const [customKeyRemoved, setCustomKeyRemoved] = useState<boolean>(false);
  const [customMaxTokens, setCustomMaxTokens] = useState<string>(modelConfig.maxTokens?.toString() || '');
  const [customTemperature, setCustomTemperature] = useState<string>(modelConfig.temperature?.toString() || '');
  const [customTopP, setCustomTopP] = useState<string>(modelConfig.topP?.toString() || '');
  const [isCustomOpenAIAdvancedOpen, setIsCustomOpenAIAdvancedOpen] = useState<boolean>(false);
  const [isTestingConnection, setIsTestingConnection] = useState<boolean>(false);

  // Combobox state
  const [modelComboboxOpen, setModelComboboxOpen] = useState<boolean>(false);

  // Dynamic model fetching state for OpenAI, Claude, and Groq
  const [openaiModels, setOpenaiModels] = useState<string[]>([]);
  const [claudeModels, setClaudeModels] = useState<string[]>([]);
  const [groqModels, setGroqModels] = useState<string[]>([]);
  const [isLoadingOpenAI, setIsLoadingOpenAI] = useState<boolean>(false);
  const [isLoadingClaude, setIsLoadingClaude] = useState<boolean>(false);
  const [isLoadingGroq, setIsLoadingGroq] = useState<boolean>(false);

  // Use global download context instead of local state
  const { isDownloading, getProgress, downloadingModels } = useOllamaDownload();

  // Built-in AI models state
  const [builtinAiModels, setBuiltinAiModels] = useState<any[]>([]);

  // Cache models by endpoint to avoid refetching when reverting endpoint changes
  const modelsCache = useRef<Map<string, OllamaModel[]>>(new Map());

  // URL validation helper
  const validateOllamaEndpoint = (url: string): boolean => {
    if (!url.trim()) return true; // Empty is valid (uses default)
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  };

  // Debounced URL validation with visual feedback
  useEffect(() => {
    const timer = setTimeout(() => {
      const trimmed = ollamaEndpoint.trim();

      if (!trimmed) {
        setEndpointValidationState('none');
      } else if (validateOllamaEndpoint(trimmed)) {
        setEndpointValidationState('valid');
      } else {
        setEndpointValidationState('invalid');
      }
    }, 500); // 500ms debounce

    return () => clearTimeout(timer);
  }, [ollamaEndpoint]);

  // Auto-unlock when API key becomes empty, 
  useEffect(() => {
    const hasContent = !!apiKey?.trim();
    if (!hasContent) {
      setIsApiKeyLocked(false);
    }
  }, [apiKey]);

  const modelOptions: Record<string, string[]> = {
    ollama: models.map((model) => model.name),
    claude: claudeModels.length > 0 ? claudeModels : CLAUDE_FALLBACK_MODELS,
    groq: groqModels.length > 0 ? groqModels : GROQ_FALLBACK_MODELS,
    openai: openaiModels.length > 0 ? openaiModels : OPENAI_FALLBACK_MODELS,
    openrouter: openRouterModels.map((m) => m.id),
    'builtin-ai': builtinAiModels.map((m) => m.name),
    'custom-openai': customOpenAIModel ? [customOpenAIModel] : [], // User specifies model manually
  };

  const requiresApiKey =
    modelConfig.provider === 'claude' ||
    modelConfig.provider === 'groq' ||
    modelConfig.provider === 'openai' ||
    modelConfig.provider === 'openrouter';

  // Whether the selected provider already has a key in the system keychain.
  const keySaved = savedApiKeys
    ? Boolean(savedApiKeys[modelConfig.provider as keyof typeof savedApiKeys])
    : Boolean(modelConfig.hasApiKey);
  const typedKey = apiKey?.trim() || null;

  // Check if Ollama endpoint has changed but models haven't been fetched yet
  const ollamaEndpointChanged = modelConfig.provider === 'ollama' &&
    ollamaEndpoint.trim() !== lastFetchedEndpoint.trim();

  // Custom OpenAI validation
  const isCustomOpenAIInvalid = modelConfig.provider === 'custom-openai' && (
    !customOpenAIEndpoint.trim() ||
    !customOpenAIModel.trim()
  );

  const isDoneDisabled =
    (requiresApiKey && !typedKey && !keySaved) ||
    (modelConfig.provider === 'ollama' && ollamaEndpointChanged) ||
    isCustomOpenAIInvalid;

  useEffect(() => {
    const fetchModelConfig = async () => {
      // If parent component manages config, skip fetch and just mark as loaded
      if (skipInitialFetch) {
        hasLoadedInitialConfig.current = true;
        return;
      }

      try {
        const data = (await invoke('api_get_model_config')) as any;
        if (data && data.provider !== null) {
          setModelConfig(data);

          // Sync ollamaEndpoint state with fetched config
          if (data.ollamaEndpoint) {
            setOllamaEndpoint(data.ollamaEndpoint);
            // Don't set lastFetchedEndpoint here - it will be set after successful model fetch
          }
          hasLoadedInitialConfig.current = true; // Mark that initial config is loaded

          // Fetch Custom OpenAI config if that's the active provider
          if (data.provider === 'custom-openai') {
            try {
              const customConfig = (await invoke('api_get_custom_openai_config')) as any;
              if (customConfig) {
                setCustomOpenAIEndpoint(customConfig.endpoint || '');
                setCustomOpenAIModel(customConfig.model || '');
                setCustomOpenAIApiKey('');
                setCustomKeySaved(Boolean(customConfig.hasApiKey));
                setCustomKeyRemoved(false);
                setCustomMaxTokens(customConfig.maxTokens?.toString() || '');
                setCustomTemperature(customConfig.temperature?.toString() || '');
                setCustomTopP(customConfig.topP?.toString() || '');
              }
            } catch (err) {
              console.error('Failed to fetch custom OpenAI config:', err);
            }
          }
        }
      } catch (error) {
        console.error('Failed to fetch model config:', error);
        hasLoadedInitialConfig.current = true; // Mark as loaded even on error
      }
    };

    fetchModelConfig();
  }, [skipInitialFetch]);

  // Sync ollamaEndpoint state when modelConfig.ollamaEndpoint changes from parent
  useEffect(() => {
    const endpoint = modelConfig.ollamaEndpoint || '';
    if (endpoint !== ollamaEndpoint) {
      setOllamaEndpoint(endpoint);
      // Don't set lastFetchedEndpoint here - only after successful model fetch
    }
    // Only mark as synced if we have a valid provider (prevents race conditions during init)
    if (modelConfig.provider) {
      hasSyncedFromParent.current = true; // Mark that we've received prop value
    }
  }, [modelConfig.ollamaEndpoint, modelConfig.provider]);

  // Sync custom OpenAI state from modelConfig (context or props)
  useEffect(() => {
    if (modelConfig.provider === 'custom-openai') {
      console.log('Syncing custom OpenAI fields from ConfigContext:', {
        endpoint: modelConfig.customOpenAIEndpoint,
        model: modelConfig.customOpenAIModel,
        hasApiKey: !!modelConfig.customOpenAIHasApiKey,
      });

      // Always sync from modelConfig (which comes from context if available)
      setCustomOpenAIEndpoint(modelConfig.customOpenAIEndpoint || '');
      setCustomOpenAIModel(modelConfig.customOpenAIModel || '');
      setCustomOpenAIApiKey('');
      setCustomKeySaved(Boolean(modelConfig.customOpenAIHasApiKey));
      setCustomKeyRemoved(false);
      setCustomMaxTokens(modelConfig.maxTokens?.toString() || '');
      setCustomTemperature(modelConfig.temperature?.toString() || '');
      setCustomTopP(modelConfig.topP?.toString() || '');
    }
  }, [
    modelConfig.provider,
    modelConfig.customOpenAIEndpoint,
    modelConfig.customOpenAIModel,
    modelConfig.customOpenAIHasApiKey,
    modelConfig.maxTokens,
    modelConfig.temperature,
    modelConfig.topP
  ]);

  // Reset hasAutoFetched flag and clear models when switching away from Ollama
  useEffect(() => {
    if (modelConfig.provider !== 'ollama') {
      setHasAutoFetched(false); // Reset flag so it can auto-fetch again if user switches back
      setModels([]); // Clear models list
      setError(''); // Clear any error state
      setOllamaNotInstalled(false); // Reset installation status
    }
  }, [modelConfig.provider]);

  // Handle endpoint changes - restore cached models or clear
  useEffect(() => {
    if (modelConfig.provider === 'ollama' &&
      ollamaEndpoint.trim() !== lastFetchedEndpoint.trim()) {

      // Check if we have cached models for this endpoint (including empty endpoint = default)
      const cachedModels = modelsCache.current.get(ollamaEndpoint.trim());

      if (cachedModels && cachedModels.length > 0) {
        // Restore cached models and update tracking
        setModels(cachedModels);
        setLastFetchedEndpoint(ollamaEndpoint.trim());
        setError('');
      } else {
        // No cache - clear models and allow refetch
        setHasAutoFetched(false);
        setModels([]);
        setError('');
      }
    }
  }, [ollamaEndpoint, lastFetchedEndpoint, modelConfig.provider]);

  // A key typed for one provider is never offered to another.
  useEffect(() => {
    setApiKey(null);
    setIsApiKeyLocked(false);
  }, [modelConfig.provider]);

  // Manual fetch function for Ollama models
  const fetchOllamaModels = async (silent = false) => {
    const trimmedEndpoint = ollamaEndpoint.trim();

    // Validate URL if provided
    if (trimmedEndpoint && !validateOllamaEndpoint(trimmedEndpoint)) {
      const errorMsg = 'Enter an Ollama address that starts with http:// or https://.';
      setError(errorMsg);
      if (!silent) {
        toast.error(errorMsg);
      }
      return;
    }

    setIsLoadingOllama(true);
    setError(''); // Clear previous errors

    try {
      const endpoint = trimmedEndpoint || null;
      const modelList = (await invoke('get_ollama_models', { endpoint })) as OllamaModel[];
      setModels(modelList);
      setLastFetchedEndpoint(trimmedEndpoint); // Track successful fetch

      // Cache the fetched models for this endpoint
      modelsCache.current.set(trimmedEndpoint, modelList);

      // Successfully fetched models, Ollama is installed
      setOllamaNotInstalled(false);
    } catch (err) {
      // Tauri rejects with a plain string; keep it so the not-installed check can match it.
      const errorMsg = errorText(err, "Couldn't load Ollama models.");
      setError(errorMsg);

      // Check if error indicates Ollama is not installed
      if (isOllamaNotInstalledError(errorMsg)) {
        setOllamaNotInstalled(true);
      } else {
        setOllamaNotInstalled(false);
      }

      if (!silent) {
        toast.error("Couldn't load Ollama models.", {
          description: errorMsg !== "Couldn't load Ollama models." ? errorMsg : undefined,
        });
      }
      console.error('Error loading models:', err);
    } finally {
      setIsLoadingOllama(false);
    }
  };

  // Auto-fetch models on initial load only (not on endpoint changes)
  useEffect(() => {
    let mounted = true;

    const initialLoad = async () => {
      // Only auto-fetch on initial load if:
      // 1. Provider is ollama
      // 2. Haven't fetched yet
      // 3. Component is still mounted
      // If skipInitialFetch is true, fetch silently (no error toasts)
      if (modelConfig.provider === 'ollama' &&
        !hasAutoFetched &&
        mounted) {
        await fetchOllamaModels(skipInitialFetch); // Silent if skipInitialFetch=true
        setHasAutoFetched(true);
      }
    };

    initialLoad();

    return () => {
      mounted = false;
    };
  }, [modelConfig.provider]); // Only depend on provider, NOT endpoint

  const loadOpenRouterModels = async () => {
    if (openRouterModels.length > 0) return; // Already loaded

    try {
      setIsLoadingOpenRouter(true);
      setOpenRouterError('');
      const data = (await invoke('get_openrouter_models')) as OpenRouterModel[];
      setOpenRouterModels(data);
    } catch (err) {
      console.error('Error loading OpenRouter models:', err);
      setOpenRouterError(errorText(err, "Couldn't load OpenRouter models."));
    } finally {
      setIsLoadingOpenRouter(false);
    }
  };

  const loadBuiltinAiModels = async () => {
    if (builtinAiModels.length > 0) return; // Already loaded

    try {
      const data = (await invoke('builtin_ai_list_models')) as any[];
      setBuiltinAiModels(data);

      // Auto-select first available model if none selected
      if (data.length > 0 && !modelConfig.model) {
        const firstAvailable = data.find((m: any) => m.status?.type === 'available');
        if (firstAvailable) {
          setModelConfig((prev: ModelConfig) => ({ ...prev, model: firstAvailable.name }));
        }
      }
    } catch (err) {
      console.error('Error loading Built-in AI models:', err);
      toast.error("Couldn't load the built-in models.");
    }
  };

  // Fetch OpenAI models from API
  // With no typed key, Rust uses the saved one.
  const loadOpenAIModels = async (key: string | null, saved: boolean) => {
    if (!key?.trim() && !saved) {
      setOpenaiModels([]); // Will use fallback via modelOptions
      return;
    }
    setIsLoadingOpenAI(true);
    try {
      const data = (await invoke('get_openai_models', { apiKey: key?.trim() || null })) as OpenAIModel[];
      setOpenaiModels(data.map((m) => m.id));
    } catch (err) {
      console.error('Error loading OpenAI models:', err);
      setOpenaiModels([]); // Will use fallback via modelOptions
    } finally {
      setIsLoadingOpenAI(false);
    }
  };

  // Fetch Anthropic (Claude) models from API
  // With no typed key, Rust uses the saved one.
  const loadClaudeModels = async (key: string | null, saved: boolean) => {
    if (!key?.trim() && !saved) {
      setClaudeModels([]); // Will use fallback via modelOptions
      return;
    }
    setIsLoadingClaude(true);
    try {
      const data = (await invoke('get_anthropic_models', { apiKey: key?.trim() || null })) as AnthropicModel[];
      setClaudeModels(data.map((m) => m.id));
    } catch (err) {
      console.error('Error loading Claude models:', err);
      setClaudeModels([]); // Will use fallback via modelOptions
    } finally {
      setIsLoadingClaude(false);
    }
  };

  // Fetch Groq models from API
  // With no typed key, Rust uses the saved one.
  const loadGroqModels = async (key: string | null, saved: boolean) => {
    if (!key?.trim() && !saved) {
      setGroqModels([]); // Will use fallback via modelOptions
      return;
    }
    setIsLoadingGroq(true);
    try {
      const data = (await invoke('get_groq_models', { apiKey: key?.trim() || null })) as GroqModel[];
      setGroqModels(data.map((m) => m.id));
    } catch (err) {
      console.error('Error loading Groq models:', err);
      setGroqModels([]); // Will use fallback via modelOptions
    } finally {
      setIsLoadingGroq(false);
    }
  };

  // Auto-fetch OpenAI models when provider is openai and we have an API key
  useEffect(() => {
    if (modelConfig.provider === 'openai' && (typedKey || keySaved)) {
      loadOpenAIModels(typedKey, keySaved);
    }
  }, [modelConfig.provider, typedKey, keySaved]);

  // Auto-fetch Claude models when provider is claude and we have an API key
  useEffect(() => {
    if (modelConfig.provider === 'claude' && (typedKey || keySaved)) {
      loadClaudeModels(typedKey, keySaved);
    }
  }, [modelConfig.provider, typedKey, keySaved]);

  // Auto-fetch Groq models when provider is groq and we have an API key
  useEffect(() => {
    if (modelConfig.provider === 'groq' && (typedKey || keySaved)) {
      loadGroqModels(typedKey, keySaved);
    }
  }, [modelConfig.provider, typedKey, keySaved]);

  // Restore cached model when async model lists become available
  useEffect(() => {
    const providerModels = modelOptions[modelConfig.provider];
    if (!providerModels || providerModels.length === 0) return;

    // If current model is already valid, nothing to do
    if (modelConfig.model && providerModels.includes(modelConfig.model)) return;

    // Try to restore from localStorage cache
    const map = JSON.parse(localStorage.getItem('providerModelMap') || '{}');
    const cachedModel = map[modelConfig.provider];
    if (cachedModel && providerModels.includes(cachedModel)) {
      setModelConfig((prev: ModelConfig) => ({ ...prev, model: cachedModel }));
    }
  }, [models, openRouterModels, builtinAiModels, openaiModels, claudeModels, groqModels, modelConfig.provider]);

  const handleSave = async () => {
    // Rust drops a saved key when the server address moves to another origin, so ask it.
    let customHasKey = false;
    // For custom-openai provider, save the custom config first
    if (modelConfig.provider === 'custom-openai') {
      try {
        await invoke('api_save_custom_openai_config', {
          endpoint: customOpenAIEndpoint.trim(),
          apiKey: customOpenAIApiKey.trim() || null,
          removeApiKey: customKeyRemoved && !customOpenAIApiKey.trim(),
          model: customOpenAIModel.trim(),
          maxTokens: customMaxTokens ? parseInt(customMaxTokens, 10) : null,
          temperature: customTemperature ? parseFloat(customTemperature) : null,
          topP: customTopP ? parseFloat(customTopP) : null,
        });
        console.log('Custom OpenAI config saved successfully');
        const saved = await invoke<{ hasApiKey?: boolean } | null>('api_get_custom_openai_config').catch(() => null);
        customHasKey = Boolean(saved?.hasApiKey);
      } catch (err) {
        console.error('Failed to save custom OpenAI config:', err);
        toast.error("Couldn't save the server settings.");
        return;
      }
    }

    const updatedConfig = {
      ...modelConfig,
      apiKey: typedKey,
      hasApiKey: requiresApiKey ? keySaved || !!typedKey : false,
      ollamaEndpoint: modelConfig.provider === 'ollama'
        ? (ollamaEndpoint.trim() || null)
        : (modelConfig.ollamaEndpoint || null),
      // Include custom OpenAI fields
      customOpenAIEndpoint: modelConfig.provider === 'custom-openai' ? customOpenAIEndpoint.trim() : null,
      customOpenAIModel: modelConfig.provider === 'custom-openai' ? customOpenAIModel.trim() : null,
      customOpenAIApiKey: null,
      customOpenAIHasApiKey: modelConfig.provider === 'custom-openai' ? customHasKey : false,
      maxTokens: modelConfig.provider === 'custom-openai' && customMaxTokens ? parseInt(customMaxTokens, 10) : null,
      temperature: modelConfig.provider === 'custom-openai' && customTemperature ? parseFloat(customTemperature) : null,
      topP: modelConfig.provider === 'custom-openai' && customTopP ? parseFloat(customTopP) : null,
      // For custom-openai, use the customOpenAIModel as the model field
      model: modelConfig.provider === 'custom-openai' ? customOpenAIModel.trim() : modelConfig.model,
    };
    // The typed key goes to Rust through onSave only; local state never keeps it.
    setModelConfig(withoutKeys(updatedConfig));
    configOnOpen.current = withoutKeys(updatedConfig);
    setApiKey(null);
    if (modelConfig.provider === 'custom-openai') {
      setCustomOpenAIApiKey('');
      setCustomKeySaved(!!updatedConfig.customOpenAIHasApiKey);
      setCustomKeyRemoved(false);
    }
    console.log('ModelSettingsModal - handleSave - Updated ModelConfig:', { provider: updatedConfig.provider, model: updatedConfig.model });

    // Persist confirmed model choice to per-provider cache
    if (updatedConfig.model) {
      const map = JSON.parse(localStorage.getItem('providerModelMap') || '{}');
      map[updatedConfig.provider] = updatedConfig.model;
      localStorage.setItem('providerModelMap', JSON.stringify(map));
    }

    if (markApiKeySaved && updatedConfig.apiKey && updatedConfig.provider !== 'custom-openai') {
      markApiKeySaved(updatedConfig.provider, true);
    }

    onSave(updatedConfig);
  };

  // Test custom OpenAI connection
  const testCustomOpenAIConnection = async () => {
    if (!customOpenAIEndpoint.trim() || !customOpenAIModel.trim()) {
      toast.error('Enter the server address and model first.');
      return;
    }

    setIsTestingConnection(true);
    try {
      await invoke<{ status: string; message: string }>('api_test_custom_openai_connection', {
        endpoint: customOpenAIEndpoint.trim(),
        apiKey: customOpenAIApiKey.trim() || null,
        model: customOpenAIModel.trim(),
      });
      toast.success('Connected to the server.');
    } catch (err) {
      toast.error("Couldn't connect to the server.", { description: errorText(err, '') || undefined });
    } finally {
      setIsTestingConnection(false);
    }
  };

  // Pull a model through Ollama. Progress and result toasts come from OllamaDownloadContext.
  const pullOllamaModel = async (modelName: string) => {
    // Prevent duplicate downloads (the backend also checks).
    if (isDownloading(modelName)) {
      toast(`${modelName} is already downloading (${Math.round(getProgress(modelName) || 0)}%).`);
      return;
    }

    try {
      const endpoint = ollamaEndpoint.trim() || null;
      await invoke('pull_ollama_model', {
        modelName,
        endpoint
      });

      // Refresh the list. The model is not selected automatically; the user picks it.
      await fetchOllamaModels(true);
    } catch (err) {
      const errorMsg = errorText(err, "Couldn't download the model.");
      console.error('Error downloading model:', err);

      if (isOllamaNotInstalledError(errorMsg)) {
        toast.error("Ollama isn't installed.", {
          description: 'Install Ollama to download models.',
          duration: 7000,
          action: {
            label: 'Download Ollama',
            onClick: openOllamaDownload
          }
        });
        setOllamaNotInstalled(true);
      }
      // Other errors are reported by OllamaDownloadContext.
    }
  };

  const downloadRecommendedModel = () => pullOllamaModel(RECOMMENDED_OLLAMA_MODEL);

  // Function to delete Ollama model
  const deleteOllamaModel = async (modelName: string) => {
    try {
      const endpoint = ollamaEndpoint.trim() || null;
      await invoke('delete_ollama_model', {
        modelName,
        endpoint
      });

      toast.success(`${modelName} deleted.`);
      await fetchOllamaModels(true); // Refresh list
    } catch (err) {
      toast.error(`Couldn't delete ${modelName}.`, { description: errorText(err, '') || undefined });
      console.error('Error deleting model:', err);
    }
  };

  // Track previous downloading models to detect completions
  const previousDownloadingRef = useRef<Set<string>>(new Set());

  // Refresh models list when download completes
  useEffect(() => {
    const current = downloadingModels;
    const previous = previousDownloadingRef.current;

    // Check if any downloads completed (were in previous, not in current)
    for (const modelName of previous) {
      if (!current.has(modelName)) {
        // Download completed, refresh models list
        console.log(`[ModelSettingsModal] Download completed for ${modelName}, refreshing list`);
        fetchOllamaModels(true);
        break; // Only refresh once even if multiple completed
      }
    }

    // Update ref for next comparison
    previousDownloadingRef.current = new Set(current);
  }, [downloadingModels]);

  // Filter Ollama models based on search query
  const filteredModels = models.filter((model) => {
    if (!searchQuery.trim()) return true;

    const query = searchQuery.toLowerCase();
    const isLoaded = modelConfig.model === model.name;
    const loadedText = isLoaded ? 'loaded' : '';

    return (
      model.name.toLowerCase().includes(query) ||
      model.size.toLowerCase().includes(query) ||
      loadedText.includes(query)
    );
  });

  const handleProviderChange = (provider: ModelConfig['provider']) => {
    // Clear error state when switching providers
    setError('');

    // Remember the current provider's model before switching
    const map = JSON.parse(localStorage.getItem('providerModelMap') || '{}');
    if (modelConfig.model) {
      map[modelConfig.provider] = modelConfig.model;
      localStorage.setItem('providerModelMap', JSON.stringify(map));
    }

    // Restore the new provider's last model, or its first option
    const savedModel = map[provider];
    const providerModels = modelOptions[provider];
    const defaultModel = providerModels && providerModels.length > 0 ? providerModels[0] : '';
    const model = savedModel && providerModels?.includes(savedModel) ? savedModel : defaultModel;

    setModelConfig({
      ...modelConfig,
      provider,
      model,
    });
    // Whether a key is saved follows from savedApiKeys.

    if (provider === 'openrouter') {
      loadOpenRouterModels();
    }

    if (provider === 'builtin-ai') {
      loadBuiltinAiModels();
    }

    if (provider === 'custom-openai') {
      invoke<any>('api_get_custom_openai_config').then((config) => {
        if (config) {
          setCustomOpenAIEndpoint(config.endpoint || '');
          setCustomOpenAIModel(config.model || '');
          setCustomOpenAIApiKey('');
          setCustomKeySaved(Boolean(config.hasApiKey));
          setCustomKeyRemoved(false);
          setCustomMaxTokens(config.maxTokens?.toString() || '');
          setCustomTemperature(config.temperature?.toString() || '');
          setCustomTopP(config.topP?.toString() || '');
        }
      }).catch((err) => {
        console.error('Failed to load custom OpenAI config:', err);
      });
    }
  };

  const providerId = useId();
  const modelLabelId = useId();
  const apiKeyId = useId();
  const endpointId = useId();
  const pullId = useId();
  const advancedId = useId();
  const endpointPanelId = useId();
  const customEndpointId = useId();
  const customModelId = useId();
  const customApiKeyId = useId();
  const ollamaHeadingId = useId();
  const builtinHeadingId = useId();

  const [ollamaDeleteTarget, setOllamaDeleteTarget] = useState<string | null>(null);
  const [pullName, setPullName] = useState<string>('');

  const isLoadingModelList =
    (modelConfig.provider === 'openrouter' && isLoadingOpenRouter) ||
    (modelConfig.provider === 'openai' && isLoadingOpenAI) ||
    (modelConfig.provider === 'claude' && isLoadingClaude) ||
    (modelConfig.provider === 'groq' && isLoadingGroq);

  const cloudName = CLOUD_PROVIDER_NAMES[modelConfig.provider];
  // Models being pulled that are not in the list yet.
  const pendingPulls = Array.from(downloadingModels).filter((name) => !models.some((m) => m.name === name));

  const submitPull = (event: FormEvent) => {
    event.preventDefault();
    const name = pullName.trim();
    if (!name) return;
    setPullName('');
    void pullOllamaModel(name);
  };

  const pullForm = (
    <form onSubmit={submitPull}>
      <SettingsGroup>
        <SettingsRow
          label="Download another model"
          htmlFor={pullId}
          description="Ollama downloads it from its library to your Ollama server."
        >
          <div className="flex gap-2">
            <Input
              id={pullId}
              value={pullName}
              onChange={(e) => setPullName(e.target.value)}
              placeholder="Model name, for example llama3.2:3b"
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
            />
            <Button type="submit" variant="secondary" disabled={!pullName.trim()}>
              Download
            </Button>
          </div>
        </SettingsRow>
      </SettingsGroup>
    </form>
  );

  const providerDescription =
    modelConfig.provider === 'builtin-ai'
      ? 'Runs on this computer, so nothing leaves it.'
      : modelConfig.provider === 'ollama'
        ? 'Runs on your Ollama server.'
        : modelConfig.provider === 'custom-openai'
          ? 'Any server with an OpenAI-compatible API.'
          : cloudName
            ? `When you create a summary, the transcript is sent to ${cloudName}. Recording and transcription stay on this computer.`
            : undefined;

  const ollamaServer = lastFetchedEndpoint || 'http://localhost:11434';

  return (
    <div className="flex flex-col gap-6">

      <SettingsGroup>
        <SettingsRow
          label="Provider"
          htmlFor={providerId}
          description={providerDescription}
          control={
            <NativeSelect
              id={providerId}
              value={modelConfig.provider}
              onChange={(e) => handleProviderChange(e.target.value as ModelConfig['provider'])}
              wrapperClassName="w-52"
            >
              {PROVIDER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
          }
        />

        {modelConfig.provider !== 'builtin-ai' && modelConfig.provider !== 'custom-openai' && modelConfig.provider !== 'ollama' && (
          <SettingsRow
            label={<span id={modelLabelId}>Model</span>}
            control={
              <Popover open={modelComboboxOpen} onOpenChange={setModelComboboxOpen} modal={true}>
                <PopoverTrigger asChild>
                  <Button
                    variant="secondary"
                    size="sm"
                    type="button"
                    role="combobox"
                    aria-expanded={modelComboboxOpen}
                    aria-labelledby={modelLabelId}
                    className="w-56 justify-between font-normal"
                  >
                    <span className={clsx('truncate', !modelConfig.model && 'text-muted')}>
                      {modelConfig.model || 'Choose a model'}
                    </span>
                    <ChevronsUpDown aria-hidden="true" className="text-muted" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-72 p-0" align="end">
                  <Command>
                    <CommandInput placeholder="Search models" />
                    <CommandList className="max-h-[300px]">
                      {isLoadingModelList ? (
                        <div className="flex items-center justify-center gap-2 py-6 text-small text-muted">
                          <Spinner size={14} />
                          Loading models…
                        </div>
                      ) : (
                        <>
                          <CommandEmpty>No models found.</CommandEmpty>
                          <CommandGroup>
                            {modelOptions[modelConfig.provider]?.map((model) => (
                              <CommandItem
                                key={model}
                                value={model}
                                onSelect={(currentValue) => {
                                  setModelConfig((prev: ModelConfig) => ({ ...prev, model: currentValue }));
                                  setModelComboboxOpen(false);
                                }}
                              >
                                <Check
                                  aria-hidden="true"
                                  className={clsx('mr-2 size-4 text-ink', modelConfig.model === model ? 'opacity-100' : 'opacity-0')}
                                />
                                <span className="truncate">{model}</span>
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        </>
                      )}
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            }
          >
            {modelConfig.provider === 'openrouter' && openRouterError ? (
              <p role="alert" className="-mt-2 text-small text-rec">
                {openRouterError}
              </p>
            ) : null}
          </SettingsRow>
        )}

        {requiresApiKey && (
          <SettingsRow
            label="API key"
            htmlFor={apiKeyId}
            description="Kept in the system keychain and used only for your summaries."
            control={
              <SecretInput
                id={apiKeyId}
                value={apiKey || ''}
                onChange={setApiKey}
                locked={isApiKeyLocked}
                onLockedChange={setIsApiKeyLocked}
                saved={keySaved}
                placeholder="Paste API key"
                className="w-64"
              />
            }
          />
        )}

        {/* Ollama server address */}
        {modelConfig.provider === 'ollama' && (
          <SettingsRow
            label="Server"
            description={isEndpointSectionCollapsed ? undefined : 'Leave empty to use http://localhost:11434.'}
            value={isEndpointSectionCollapsed ? <span className="font-mono text-small">{ollamaServer}</span> : undefined}
            control={
              <Button
                type="button"
                variant="plain"
                size="sm"
                aria-expanded={!isEndpointSectionCollapsed}
                aria-controls={endpointPanelId}
                onClick={() => setIsEndpointSectionCollapsed(!isEndpointSectionCollapsed)}
              >
                {isEndpointSectionCollapsed ? 'Change' : 'Done'}
              </Button>
            }
          >
            {!isEndpointSectionCollapsed && (
              <div id={endpointPanelId} className="flex flex-col gap-2">
                <div className="flex gap-2">
                  <Input
                    id={endpointId}
                    type="url"
                    aria-label="Ollama server address"
                    aria-invalid={endpointValidationState === 'invalid' || undefined}
                    aria-describedby={endpointValidationState === 'invalid' ? `${endpointId}-error` : undefined}
                    value={ollamaEndpoint}
                    onChange={(e) => {
                      setOllamaEndpoint(e.target.value);
                      // Clear models and errors so stale data is not shown for a new endpoint
                      if (e.target.value.trim() !== lastFetchedEndpoint.trim()) {
                        setModels([]);
                        setError('');
                      }
                    }}
                    placeholder="http://localhost:11434"
                    spellCheck={false}
                    className="font-mono"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => fetchOllamaModels()}
                    disabled={isLoadingOllama}
                  >
                    {isLoadingOllama ? 'Loading…' : 'Load models'}
                  </Button>
                </div>
                {endpointValidationState === 'invalid' ? (
                  <p id={`${endpointId}-error`} className="text-small text-rec">
                    Enter an address that starts with http:// or https://.
                  </p>
                ) : ollamaEndpointChanged && !error ? (
                  <p className="text-small text-muted">Load the models from this server before saving.</p>
                ) : null}
              </div>
            )}
          </SettingsRow>
        )}

        {/* Custom OpenAI-compatible server */}
        {modelConfig.provider === 'custom-openai' && (
          <>
            <SettingsRow
              label="Server address"
              htmlFor={customEndpointId}
              description="Base URL of the OpenAI-compatible API."
              control={
                <Input
                  id={customEndpointId}
                  type="url"
                  required
                  value={customOpenAIEndpoint}
                  onChange={(e) => setCustomOpenAIEndpoint(e.target.value)}
                  placeholder="http://localhost:8000/v1"
                  spellCheck={false}
                  className="w-64 font-mono"
                />
              }
            />
            <SettingsRow
              label="Model"
              htmlFor={customModelId}
              control={
                <Input
                  id={customModelId}
                  required
                  value={customOpenAIModel}
                  onChange={(e) => setCustomOpenAIModel(e.target.value)}
                  placeholder="For example llama-3-70b"
                  spellCheck={false}
                  className="w-64"
                />
              }
            />
            <SettingsRow
              label="API key"
              htmlFor={customApiKeyId}
              description="Optional. A saved key is only ever sent to the server it was saved for."
              control={
                <SecretInput
                  id={customApiKeyId}
                  value={customOpenAIApiKey}
                  onChange={setCustomOpenAIApiKey}
                  saved={customKeySaved && !customKeyRemoved}
                  onRemove={() => setCustomKeyRemoved(true)}
                  placeholder="Optional"
                  className="w-64"
                />
              }
            />
            <SettingsRow
              label="Advanced"
              description="Maximum tokens, temperature and top P."
              control={
                <Button
                  type="button"
                  variant="plain"
                  size="sm"
                  aria-expanded={isCustomOpenAIAdvancedOpen}
                  aria-controls={advancedId}
                  onClick={() => setIsCustomOpenAIAdvancedOpen(!isCustomOpenAIAdvancedOpen)}
                >
                  {isCustomOpenAIAdvancedOpen ? 'Hide' : 'Show'}
                </Button>
              }
            >
              {isCustomOpenAIAdvancedOpen && (
                <div id={advancedId} className="grid gap-3 sm:grid-cols-3">
                  <Field label="Maximum tokens">
                    <Input
                      type="number"
                      value={customMaxTokens}
                      onChange={(e) => setCustomMaxTokens(e.target.value)}
                      placeholder="4096"
                      className="tabular-nums"
                    />
                  </Field>
                  <Field label="Temperature" hint="0 to 2">
                    <Input
                      type="number"
                      step="0.1"
                      min="0"
                      max="2"
                      value={customTemperature}
                      onChange={(e) => setCustomTemperature(e.target.value)}
                      placeholder="0.7"
                      className="tabular-nums"
                    />
                  </Field>
                  <Field label="Top P" hint="0 to 1">
                    <Input
                      type="number"
                      step="0.1"
                      min="0"
                      max="1"
                      value={customTopP}
                      onChange={(e) => setCustomTopP(e.target.value)}
                      placeholder="0.9"
                      className="tabular-nums"
                    />
                  </Field>
                </div>
              )}
            </SettingsRow>
            <SettingsRow
              label="Connection"
              description="Sends a short test request to the server."
              control={
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={testCustomOpenAIConnection}
                  disabled={isTestingConnection || !customOpenAIEndpoint.trim() || !customOpenAIModel.trim()}
                >
                  {isTestingConnection ? (
                    <>
                      <Spinner size={14} className="text-current" />
                      Testing…
                    </>
                  ) : (
                    'Test connection'
                  )}
                </Button>
              }
            />
          </>
        )}
      </SettingsGroup>

      {/* Ollama models */}
      {modelConfig.provider === 'ollama' && (
        <section aria-labelledby={ollamaHeadingId} className="flex flex-col gap-2">
          <div className="flex items-end justify-between gap-4 px-1">
            <h4 id={ollamaHeadingId} className="text-footnote font-semibold text-ink">
              Ollama models
            </h4>
            {isEndpointSectionCollapsed && (
              <Button
                type="button"
                variant="plain"
                size="sm"
                className="-mr-3"
                onClick={() => fetchOllamaModels()}
                disabled={isLoadingOllama}
              >
                Refresh
              </Button>
            )}
          </div>

          {models.length > 0 && (
            <SearchInput
              aria-label="Search Ollama models"
              placeholder="Search models"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          )}

          {isLoadingOllama ? (
            <ModelListSkeleton />
          ) : models.length === 0 ? (
            ollamaNotInstalled ? (
              <div className="flex flex-col items-start gap-2 px-1">
                <p className="text-body text-ink">Ollama isn't installed or isn't running.</p>
                <p className="text-small text-muted">Install Ollama, restart Swaraloka, then load the models.</p>
                <Button type="button" variant="secondary" size="sm" onClick={openOllamaDownload}>
                  Download Ollama
                </Button>
              </div>
            ) : ollamaEndpointChanged ? (
              <p className="px-1 text-small text-muted">Load the models from the new server address.</p>
            ) : (
              <SettingsGroup>
                <div className="flex min-h-14 items-center gap-4 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-body font-medium text-ink">{RECOMMENDED_OLLAMA_MODEL}</p>
                    <p className="mt-0.5 text-small tabular-nums text-muted">About 800 MB · Recommended</p>
                  </div>
                  {isDownloading(RECOMMENDED_OLLAMA_MODEL) ? (
                    <div className="flex shrink-0 items-center gap-2">
                      <Progress
                        value={getProgress(RECOMMENDED_OLLAMA_MODEL) ?? null}
                        label={`Downloading ${RECOMMENDED_OLLAMA_MODEL}`}
                        className="w-24"
                      />
                      <span className="w-9 text-right text-small tabular-nums text-muted" aria-hidden="true">
                        {Math.round(getProgress(RECOMMENDED_OLLAMA_MODEL) || 0)}%
                      </span>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={downloadRecommendedModel}
                      aria-label={`Download ${RECOMMENDED_OLLAMA_MODEL}`}
                    >
                      Download
                    </Button>
                  )}
                </div>
              </SettingsGroup>
            )
          ) : (
            !ollamaEndpointChanged &&
            (filteredModels.length === 0 ? (
              <p className="px-1 text-small text-muted">No models match &ldquo;{searchQuery}&rdquo;.</p>
            ) : (
              <SettingsGroup
                aria-labelledby={ollamaHeadingId}
                className={clsx(
                  layout === 'dialog' ? 'max-h-[40vh] overflow-y-auto' : 'max-h-[calc(100vh-450px)] min-h-32 overflow-y-auto',
                )}
              >
                {filteredModels.map((model) => {
                  const progress = getProgress(model.name);
                  const modelIsDownloading = isDownloading(model.name);
                  const isSelected = modelConfig.model === model.name;
                  return (
                    <div key={model.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-body font-medium text-ink">{model.name}</p>
                        <p className="mt-0.5 text-small tabular-nums text-muted">{model.size}</p>
                      </div>
                      {modelIsDownloading && progress !== undefined ? (
                        <div className="flex shrink-0 items-center gap-2">
                          <Progress value={progress} label={`Downloading ${model.name}`} className="w-24" />
                          <span className="w-9 text-right text-small tabular-nums text-muted" aria-hidden="true">
                            {Math.round(progress)}%
                          </span>
                        </div>
                      ) : null}
                      {isSelected ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-small font-medium text-ink">
                          <Check aria-hidden="true" className="size-4 text-ok" />
                          In use
                        </span>
                      ) : !modelIsDownloading ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          aria-label={`Use ${model.name}`}
                          onClick={() => setModelConfig((prev: ModelConfig) => ({ ...prev, model: model.name }))}
                        >
                          Use
                        </Button>
                      ) : null}
                      {!modelIsDownloading && (
                        <MoreMenu size="sm" label={`More for ${model.name}`} triggerClassName="text-muted hover:text-ink">
                          <MenuItem destructive onSelect={() => setOllamaDeleteTarget(model.name)}>
                            Delete…
                          </MenuItem>
                        </MoreMenu>
                      )}
                    </div>
                  );
                })}
              </SettingsGroup>
            ))
          )}

          {pendingPulls.length > 0 && (
            <SettingsGroup aria-live="polite">
              {pendingPulls.map((name) => {
                const progress = getProgress(name);
                return (
                  <div key={name} className="flex min-h-14 items-center gap-4 px-4 py-2.5">
                    <p className="min-w-0 flex-1 truncate text-body font-medium text-ink">{name}</p>
                    <Progress value={progress ?? null} label={`Downloading ${name}`} className="w-24" />
                    <span className="w-9 text-right text-small tabular-nums text-muted" aria-hidden="true">
                      {progress !== undefined ? `${Math.round(progress)}%` : ''}
                    </span>
                  </div>
                );
              })}
            </SettingsGroup>
          )}

          {!isLoadingOllama && !ollamaNotInstalled && !ollamaEndpointChanged && pullForm}
        </section>
      )}

      {modelConfig.provider === 'builtin-ai' && (
        <section aria-labelledby={builtinHeadingId} className="flex flex-col gap-2">
          <h4 id={builtinHeadingId} className="px-1 text-footnote font-semibold text-ink">
            Built-in models
          </h4>
          <BuiltInModelManager
            selectedModel={modelConfig.model}
            layout={layout}
            onModelSelect={(model) => setModelConfig((prev: ModelConfig) => ({ ...prev, model }))}
          />
        </section>
      )}

      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="secondary" onClick={handleCancel}>
            Cancel
          </Button>
        )}
        <Button type="button" onClick={handleSave} disabled={isDoneDisabled}>
          Save
        </Button>
      </div>

      <ConfirmDialog
        open={ollamaDeleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setOllamaDeleteTarget(null);
        }}
        title={`Delete ${ollamaDeleteTarget ?? 'model'}?`}
        description="The model is removed from your Ollama server. You can download it again later."
        confirmLabel="Delete"
        tone="danger"
        onConfirm={() => {
          const name = ollamaDeleteTarget;
          setOllamaDeleteTarget(null);
          if (name) void deleteOllamaModel(name);
        }}
      />
    </div>
  );
}
