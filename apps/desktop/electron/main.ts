import {
  app,
  BrowserWindow,
  ipcMain,
  session,
  desktopCapturer,
  globalShortcut,
  shell,
  systemPreferences,
} from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureScreenContext } from "../src/capture/capture";
import { terminateOcrWorker } from "../src/capture/ocr";

const __dirname = dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
// Kept here so that a recreated overlay window gets the same setting.
let isContentProtected = true;

const WEB_APP_URL = process.env.WEB_URL || "http://localhost:3000";
const OVERLAY_SHORTCUT = "CommandOrControl+Shift+T";
// "Save as" in most apps, so it is only claimed while a session is running.
const CODING_SHORTCUT = "CommandOrControl+Shift+S";
const LOAD_RETRY_MS = 2000;

/** Loads a page and keeps trying while the web app is not reachable yet. */
function loadWithRetry(win: BrowserWindow, url: string) {
  const load = () => {
    if (win.isDestroyed()) return;
    win.loadURL(url).catch((err) => {
      if (win.isDestroyed()) return;
      // ERR_ABORTED: the page was redirected or navigated elsewhere.
      if (err?.code === "ERR_ABORTED") return;
      console.warn(`[Desktop] Could not load ${url} (${err?.code}), retrying.`);
      setTimeout(load, LOAD_RETRY_MS);
    });
  };
  load();
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    frame: true,
    transparent: false,
    alwaysOnTop: false,
    skipTaskbar: false,
    title: "Ted Intelligence",
    webPreferences: {
      preload: join(__dirname, "preload.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  loadWithRetry(mainWindow, WEB_APP_URL);

  mainWindow.on("closed", () => {
    mainWindow = null;
    app.quit();
  });
}

function setClickThrough(win: BrowserWindow, enabled: boolean) {
  // Linux cannot forward mouse moves to a click-through window, so the overlay
  // would never notice the pointer and stay unusable. Keep it clickable there.
  if (process.platform === "linux") return;
  win.setIgnoreMouseEvents(enabled, { forward: true });
}

function createOverlayWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: "#00000000",
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
      // The overlay records audio while other apps have the focus.
      backgroundThrottling: false,
    },
  });
  overlayWindow = win;

  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setContentProtection(isContentProtected);

  // Start click-through: until the page runs, the window is an invisible sheet
  // that would swallow every click. The page takes over from here.
  setClickThrough(win, true);
  // The page claims the shortcut again if its session is still running.
  win.webContents.on("did-start-loading", () => setCodingShortcut(false));
  win.webContents.on("render-process-gone", () => {
    setCodingShortcut(false);
    if (win.isDestroyed()) return;
    setClickThrough(win, true);
    loadWithRetry(win, `${WEB_APP_URL}/overlay`);
  });

  loadWithRetry(win, `${WEB_APP_URL}/overlay`);

  win.on("closed", () => {
    if (app.isReady()) setCodingShortcut(false);
    overlayWindow = null;
  });
  return win;
}

function showOverlay() {
  const win = overlayWindow ?? createOverlayWindow();
  win.show();
  win.focus();
}

function setCodingShortcut(enabled: boolean): boolean {
  globalShortcut.unregister(CODING_SHORTCUT);
  if (!enabled) return true;

  return globalShortcut.register(CODING_SHORTCUT, () => {
    // Keep the focus in the editor the user is working in.
    overlayWindow?.showInactive();
    overlayWindow?.webContents.send("desktop:coding-shortcut");
  });
}

/** Captures the screen without the overlay, which would cover the problem. */
async function captureWithoutOverlay() {
  overlayWindow?.setContentProtection(true);
  try {
    return await captureScreenContext();
  } finally {
    overlayWindow?.setContentProtection(isContentProtected);
  }
}

function toggleOverlay() {
  if (overlayWindow?.isVisible()) overlayWindow.hide();
  else showOverlay();
}

function isTedPage(url: string): boolean {
  try {
    return new URL(url).origin === new URL(WEB_APP_URL).origin;
  } catch {
    return false;
  }
}

const ALLOWED_PERMISSIONS = new Set([
  "media",
  "display-capture",
  "clipboard-read",
  "clipboard-sanitized-write",
]);

function registerPermissionHandlers() {
  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      if (
        !ALLOWED_PERMISSIONS.has(permission) ||
        !isTedPage(webContents.getURL())
      ) {
        callback(false);
        return;
      }

      const mediaTypes =
        "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
      if (process.platform === "darwin" && mediaTypes.includes("audio")) {
        // Shows the macOS prompt once. If denied, the page gets a regular
        // NotAllowedError instead of a silent microphone.
        systemPreferences
          .askForMediaAccess("microphone")
          .then(callback, () => callback(false));
        return;
      }

      callback(true);
    },
  );

  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    // Must be answered exactly once. An empty answer rejects the request in the
    // page but also throws here, which is expected.
    const deny = () => {
      try {
        callback({});
      } catch {
        // Expected, see above
      }
    };

    desktopCapturer
      .getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })
      .then(
        ([screen]) => {
          if (!screen) {
            console.error("[Desktop] No screen available to capture.");
            deny();
            return;
          }

          const supportsLoopback =
            process.platform === "win32" || process.platform === "darwin";
          callback(
            request.audioRequested && supportsLoopback
              ? { video: screen, audio: "loopback" }
              : { video: screen },
          );
        },
        (err) => {
          // Screen recording permission missing
          console.error("[Desktop] Screen capture unavailable:", err?.message);
          deny();
        },
      )
      .catch((err) => {
        console.error("[Desktop] Display capture failed:", err?.message);
      });
  });
}

function registerIpcHandlers() {
  ipcMain.handle("desktop:setClickThrough", (_event, enabled: boolean) => {
    if (overlayWindow) setClickThrough(overlayWindow, Boolean(enabled));
  });

  ipcMain.handle("desktop:setAlwaysOnTop", (_event, enabled: boolean) => {
    overlayWindow?.setAlwaysOnTop(Boolean(enabled), "screen-saver");
  });

  ipcMain.handle("desktop:setContentProtection", (_event, enabled: boolean) => {
    isContentProtected = Boolean(enabled);
    overlayWindow?.setContentProtection(isContentProtected);
  });

  ipcMain.handle("desktop:showOverlay", () => {
    mainWindow?.minimize();
    showOverlay();
  });

  ipcMain.handle("desktop:stopSession", (_event, sessionId?: string) => {
    overlayWindow?.hide();
    if (mainWindow) {
      mainWindow.restore();
      mainWindow.focus();
      mainWindow.webContents.send("desktop:session-ended", sessionId);
    }
  });

  ipcMain.handle("desktop:captureScreenContext", () =>
    captureWithoutOverlay(),
  );

  ipcMain.handle("desktop:setCodingShortcut", (_event, enabled: boolean) =>
    setCodingShortcut(Boolean(enabled)),
  );

  ipcMain.handle("desktop:navigateTo", async (_event, url: string) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });
}

// A second instance could not register the shortcut and would add a second
// overlay on top of the first, so hand over to the running one.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    mainWindow?.restore();
    mainWindow?.focus();
  });

  void app.whenReady().then(() => {
    registerPermissionHandlers();
    registerIpcHandlers();

    if (!globalShortcut.register(OVERLAY_SHORTCUT, toggleOverlay)) {
      console.warn(
        `[Desktop] ${OVERLAY_SHORTCUT} is already used by another app. Open the overlay from the main window instead.`,
      );
    }

    createMainWindow();
    createOverlayWindow();

    app.on("activate", () => {
      if (!mainWindow) createMainWindow();
    });
  });
}

app.on("will-quit", () => {
  // Only valid once the app is ready; a second instance quits before that.
  if (app.isReady()) globalShortcut.unregisterAll();
  void terminateOcrWorker();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
