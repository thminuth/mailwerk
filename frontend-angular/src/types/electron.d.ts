export interface ElectronIpcRenderer {
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (...args: unknown[]) => void): void;
}

export interface ElectronShell {
  openExternal(url: string): Promise<void>;
}

export interface ElectronApi {
  ipcRenderer: ElectronIpcRenderer;
  shell: ElectronShell;
}

declare global {
  interface Window {
    require?: (module: 'electron') => ElectronApi;
  }
}
