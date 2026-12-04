import {
  app,
  BrowserWindow,
  ipcMain,
  session,
  desktopCapturer,
  globalShortcut,
  shell,
} from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureScreen } from "../src/capture/screen";
import { extractScreenText } from "../src/capture/ocr";
import { buildContext } from "../src/capture/context";

const __dirname = dirname(fileURLToPath(import.meta.url));

let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
const WEB_APP_URL = process.env.WEB_URL || "http://localhost:3000";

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

  mainWindow.loadURL(WEB_APP_URL);

  mainWindow.on("closed", () => {
    mainWindow = null;
    app.quit();
  });
}

function createOverlayWindow() {
  overlayWindow = new BrowserWindow({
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
    },
  });

  overlayWindow.setAlwaysOnTop(true, "screen-saver");
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWindow.setIgnoreMouseEvents(false, { forward: true });

  overlayWindow.loadURL(`${WEB_APP_URL}/overlay`);

  overlayWindow.on("closed", () => {
    overlayWindow = null;
  });
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, permission, callback) => {
      if (
        permission === "media" ||
        permission === "display-capture" ||
        permission === "clipboard-read" ||
        permission === "clipboard-sanitized-write"
      ) {
        callback(true);
        return;
      }

      callback(false);
    },
  );

  session.defaultSession.setDisplayMediaRequestHandler(
    (request, callback) => {
      desktopCapturer
        .getSources({ types: ["screen", "window"] })
        .then((sources) => {
          const screenSource = sources[0];
          if (!screenSource) {
            console.error("No screen capture sources found.");
            callback({});
            return;
          }

          if (
            request.audioRequested &&
            (process.platform === "win32" || process.platform === "darwin")
          ) {
            try {
              callback({ video: screenSource, audio: "loopback" } as any);
              return;
            } catch {
              // Fallback to video-only if loopback is unsupported on OS version
            }
          }

          callback({ video: screenSource });
        })
        .catch((err) => {
          console.error("Failed to get desktop sources:", err);
          callback({});
        });
    },
  );

  ipcMain.handle("desktop:setClickThrough", (_event, enabled: boolean) => {
    overlayWindow?.setIgnoreMouseEvents(enabled, { forward: true });
  });

  ipcMain.handle("desktop:setAlwaysOnTop", (_event, enabled: boolean) => {
    overlayWindow?.setAlwaysOnTop(enabled, "screen-saver");
  });

  ipcMain.handle("desktop:setContentProtection", (_event, enabled: boolean) => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setContentProtection(enabled);
    }
  });

  ipcMain.handle("desktop:showOverlay", () => {
    if (mainWindow) {
      mainWindow.minimize();
    }
    if (!overlayWindow) {
      createOverlayWindow();
    }
    overlayWindow?.show();
    overlayWindow?.focus();
  });

  ipcMain.handle("desktop:stopSession", (_event, sessionId?: string) => {
    overlayWindow?.hide();
    if (mainWindow) {
      mainWindow.restore();
      mainWindow.focus();
      mainWindow.webContents.send("desktop:session-ended", sessionId);
    }
  });

  ipcMain.handle("desktop:captureScreenContext", async () => {
    try {
      const sources = await captureScreen();
      const primary = sources[0];
      if (!primary) return null;

      const jpegBuffer = primary.thumbnail.toJPEG(75);
      const imageDataUrl = `data:image/jpeg;base64,${jpegBuffer.toString("base64")}`;
      const pngBuffer = primary.thumbnail.toPNG();
      const rawText = await extractScreenText(pngBuffer);
      const ctx = buildContext(rawText);

      return {
        imageDataUrl,
        ocrText: ctx.text,
        timestamp: ctx.timestamp,
      };
    } catch (err) {
      console.error("[Desktop] captureScreenContext error:", err);
      return null;
    }
  });

  ipcMain.handle("desktop:navigateTo", async (_event, url: string) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });

  // Global shortcut: Cmd/Ctrl + Shift + T toggles the floating overlay
  globalShortcut.register("CommandOrControl+Shift+T", () => {
    if (!overlayWindow) {
      createOverlayWindow();
    }
    if (overlayWindow?.isVisible()) {
      overlayWindow.hide();
    } else {
      overlayWindow?.show();
      overlayWindow?.focus();
    }
  });

  createMainWindow();
  createOverlayWindow();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (!mainWindow) {
    createMainWindow();
  }
});
