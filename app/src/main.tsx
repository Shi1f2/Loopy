import '@fontsource-variable/bricolage-grotesque/wght.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(console.error);
  // A tapped notification, while the app is already open.
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'open') location.hash = event.data.hash;
  });
}

createRoot(document.getElementById('root')!).render(<App />);
