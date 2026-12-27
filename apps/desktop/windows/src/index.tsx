import { createRoot } from 'react-dom/client';
import App from './App';
import './glass.css';
import { registerLargeFiles } from '../../../mobile/largeFiles';
import { largeFiles } from './shell';

registerLargeFiles(largeFiles);

createRoot(document.getElementById('root')!).render(<App />);
