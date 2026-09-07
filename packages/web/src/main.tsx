import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App.tsx';
import { AppProvider } from './lib/app-context.tsx';
import { AuthProvider } from './lib/auth-context.tsx';
import { PlayerProvider } from './lib/player-context.tsx';
import { AuthGate } from './ui/AuthGate.tsx';
import { ToastProvider } from './ui/base.tsx';

const container = document.getElementById('root');
if (!container) throw new Error('找不到 #root 挂载点');

createRoot(container).render(
  <StrictMode>
    <ToastProvider>
      <AuthProvider>
        <AuthGate>
          <AppProvider>
            <PlayerProvider>
              <App />
            </PlayerProvider>
          </AppProvider>
        </AuthGate>
      </AuthProvider>
    </ToastProvider>
  </StrictMode>,
);
