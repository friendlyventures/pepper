import { createContext } from 'react';

// Mobile uses the native animation lifecycle. Desktop windows can stay
// mounted and keep processing messages even when completely covered.
export const AnimationVisible = createContext(true);
