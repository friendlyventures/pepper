export const isLinux = (globalThis as { pepper?: { shell?: { isLinux?: boolean } } }).pepper?.shell?.isLinux === true;
