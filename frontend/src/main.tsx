import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/globals.css';

// Dark mode follows the OS: toggle the `dark` class on <html> (Tailwind darkMode: 'class').
function syncColorScheme() {
  const query = window.matchMedia?.('(prefers-color-scheme: dark)');
  const apply = () => document.documentElement.classList.toggle('dark', !!query?.matches);
  apply();
  query?.addEventListener?.('change', apply);
}
syncColorScheme();

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

async function start(container: HTMLElement) {
  // `pnpm run dev:mock` only: a synthetic native layer so the UI runs in a normal browser.
  // `import.meta.env.DEV` is false in production builds, so this branch and the mock module are
  // removed from the bundle.
  if (import.meta.env.DEV && import.meta.env.VITE_TAURI_MOCK === '1') {
    const { installTauriMock } = await import('../dev/tauri-mock');
    installTauriMock();
  }

  // No <StrictMode>: its double-invoked effects would register Tauri listeners
  // and start native calls twice.
  createRoot(container).render(<App />);
}

void start(root);
