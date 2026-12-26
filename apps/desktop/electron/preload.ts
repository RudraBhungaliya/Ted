import { ipcRenderer, contextBridge } from "electron";

contextBridge.exposeInMainWorld("desktopControls", {
  setClickThrough(enabled: boolean) {
    return ipcRenderer.invoke("desktop:setClickThrough", enabled);
  },
  setAlwaysOnTop(enabled: boolean) {
    return ipcRenderer.invoke("desktop:setAlwaysOnTop", enabled);
  },
  showOverlay() {
    return ipcRenderer.invoke("desktop:showOverlay");
  },
  stopSession(sessionId?: string) {
    return ipcRenderer.invoke("desktop:stopSession", sessionId);
  },
  setContentProtection(enabled: boolean) {
    return ipcRenderer.invoke("desktop:setContentProtection", enabled);
  },
  captureScreenContext() {
    return ipcRenderer.invoke("desktop:captureScreenContext");
  },
  navigateTo(url: string) {
    return ipcRenderer.invoke("desktop:navigateTo", url);
  },
  onSessionEnded(callback: () => void) {
    const listener = () => callback();
    ipcRenderer.on("desktop:session-ended", listener);
    return () => {
      ipcRenderer.off("desktop:session-ended", listener);
    };
  },
});
