import { render } from 'preact';
import { App } from './ui/App.tsx';
import { ErrorBoundary } from './ui/ErrorBoundary.tsx';
import './ui/style.css';

interface BootWindow extends Window {
  __cf25MarkBooted?: () => void;
  __cf25Booted?: boolean;
}

const root = document.getElementById('app');
if (root === null) {
  throw new Error('missing #app mount point');
}

render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
  root,
);

// Tells the watchdog in public/boot-guard.js that the interface is alive.
const boot = window as BootWindow;
if (typeof boot.__cf25MarkBooted === 'function') boot.__cf25MarkBooted();
else boot.__cf25Booted = true;
