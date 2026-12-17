import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import {BrandingProvider} from './lib/branding.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <BrandingProvider>
      <App />
    </BrandingProvider>
  </ErrorBoundary>
);
