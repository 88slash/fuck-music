import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App.tsx';
import { AppProvider } from './lib/app-context.tsx';
import { PlayerProvider } from './lib/player-context.tsx';
import { ToastProvider } from './ui/base.tsx';

const container = document.getElementById('root');
if (!container) throw new Error('找不到 #root 挂载点');

createRoot(container).render(
  <StrictMode>
    <ToastProvider>
      <AppProvider>
        <PlayerProvider>
          <App />
        </PlayerProvider>
      </AppProvider>
    </ToastProvider>
  </StrictMode>,
);
