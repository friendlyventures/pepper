import { createContext } from 'react';

// A ring does not claim audio. The consent handler sets this only after
// permission is granted and keeps it set through minimization and recovery.
export const CallAudio = createContext(false);
