import { render } from 'preact';
import { App } from './ui/App.tsx';
import './ui/style.css';

const root = document.getElementById('app');
if (root === null) {
  throw new Error('missing #app mount point');
}
render(<App />, root);
