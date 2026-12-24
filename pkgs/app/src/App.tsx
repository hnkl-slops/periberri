import { useEffect } from 'react';
import { useSnapshot } from 'valtio';
import { ToastProvider } from './components/Toast.tsx';
import { studioStore } from './state/studioStore.ts';
import { MainWorkspace } from './views/MainWorkspace.tsx';

export function App() {
  const snap = useSnapshot(studioStore);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = snap.theme;
    }
  }, [snap.theme]);

  useEffect(() => {
    document.documentElement.lang = snap.language;
  }, [snap.language]);

  return (
    <ToastProvider maxToasts={4}>
      <MainWorkspace />
    </ToastProvider>
  );
}
