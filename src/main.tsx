import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './lib/install.ts'; // listens for the install prompt before React renders
import { logEvent } from './lib/log.ts';
import { startSession } from './state/session.ts';
import { App } from './ui/App.tsx';
import './styles/index.css';

addEventListener('error', (e) => logEvent('error', 'window', `${e.message} at ${e.filename}:${e.lineno}`));
addEventListener('unhandledrejection', (e) => logEvent('error', 'window', `Unhandled promise rejection: ${String(e.reason)}`));

startSession();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
