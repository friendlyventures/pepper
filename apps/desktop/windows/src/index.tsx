import { createRoot } from 'react-dom/client';
import App from './App';
import './glass.css';
import { registerLargeFiles } from '../../../mobile/largeFiles';
import { largeFiles } from './shell';
import { videoDirectory } from './videoStorage';

registerLargeFiles(largeFiles);
void videoDirectory().catch(() => {});

createRoot(document.getElementById('root')!).render(<App />);
