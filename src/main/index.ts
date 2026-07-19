import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, session, shell } from "electron";
import { createTray } from "./tray";
import { HotkeyManager } from "./hotkey";
import { AudioCapture } from "./audio";
import { SettingsStore } from "./settings";
import { CompanionManager } from "./companion";
import { installSafeLogging } from "./logging";
import { neoConfig } from "../config/neo-config";
import { CircleExplainService } from "./circle-explain";
import { NativeCoreClient, setActiveNativeCore } from "./native-core";
import { localSttWorker, stopLocalSttWorker } from "../services/transcription/stt-worker";
import { localPlanner, stopLocalPlanner } from "../services/local-planner";
import { localVlm, stopLocalVlm } from "../services/local-vlm";
import { kokoroWorker, stopKokoroWorker } from "../services/tts/kokoro-worker";
import { vadWorker, stopVadWorker } from "../services/transcription/vad-worker";
import path from "path";
import * as fs from "fs";
import { verificationSnapshot } from "./verification-state";
import { cancelStep, continueStep } from "./step-gate";

app.setName("Neo");
app.setPath("userData", path.join(app.getPath("appData"), "Neo"));
installSafeLogging();

let chatWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
let overlayWindows: BrowserWindow[] = [];
/** Tiny always-on-top window — sits beside native cursor and works OVER the taskbar. */
let companionCursorWin: BrowserWindow | null = null;

const settings = new SettingsStore();
let companion: CompanionManager;
let nativeCore: NativeCoreClient | null = null;
let audioCapture: AudioCapture;
const circleExplain = new CircleExplainService();
let cursorBuddyInterval: ReturnType<typeof setInterval> | null = null;
let lastBuddyX = Number.NaN;
let lastBuddyY = Number.NaN;
let buddyTick = 0;
let buddyFailCount = 0;

function createCompanionCursorWindow(): BrowserWindow {
  const cfg = neoConfig().cursor;
  const point = screen.getCursorScreenPoint();
  const pos = clampBuddyPos(point.x + cfg.offsetX, point.y + cfg.offsetY);

  const win = new BrowserWindow({
    width: cfg.width,
    height: cfg.height,
    x: pos.x,
    y: pos.y,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    show: false,
    fullscreenable: false,
    backgroundColor: "#00000000",
    thickFrame: false,
    roundedCorners: false,
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.setMenuBarVisibility(false);
  // Click-through — must not capture scroll / wheel like a pad
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  try {
    win.removeMenu?.();
  } catch {
    /* ignore */
  }

  win.loadFile(
    path.join(__dirname, "..", "..", "src", "renderer", "companion-cursor", "index.html")
  );

  win.webContents.on("console-message", (details) => {
    console.log(`[companion-cursor:${details.level}] ${details.message} (line ${details.lineNumber})`);
  });

  const showBuddy = () => {
    if (win.isDestroyed()) return;
    win.showInactive();
    promoteCompanionCursor(win);
    console.log(
      "[Neo] Companion cursor ready (Neo forward mark — no wave pad)"
    );
  };

  win.once("ready-to-show", showBuddy);
  // Fallback: transparent windows sometimes skip ready-to-show on Windows
  win.webContents.once("did-finish-load", () => {
    setTimeout(showBuddy, 50);
  });

  return win;
}

/** Keep buddy on a real display (multi-monitor / edge of screen). */
function clampBuddyPos(x: number, y: number): { x: number; y: number } {
  const cfg = neoConfig().cursor;
  const nearest = screen.getDisplayNearestPoint({ x, y });
  // Prefer workArea so we don't sit under auto-hidden taskbar dead zones oddly
  const b = nearest.workArea || nearest.bounds;
  const maxX = b.x + b.width - cfg.width;
  const maxY = b.y + b.height - cfg.height;
  return {
    x: Math.round(Math.min(Math.max(x, b.x), maxX)),
    y: Math.round(Math.min(Math.max(y, b.y), maxY)),
  };
}

function promoteCompanionCursor(win: BrowserWindow): void {
  if (!win || win.isDestroyed()) return;
  try {
    win.setAlwaysOnTop(true, "screen-saver");
    win.setIgnoreMouseEvents(true, { forward: true });
    win.moveTop();
    if (!win.isVisible()) win.showInactive();
  } catch {
    /* ignore */
  }
}

/**
 * Follow native cursor with ONE small topmost window.
 * Fixes: dual-cursor (no overlay buddy), stuck center (bounds clamp + recreate),
 * taskbar z-order (screen-saver always-on-top + periodic promote).
 */
function startCursorBuddy(): void {
  const cfg = neoConfig().cursor;
  if (!companionCursorWin || companionCursorWin.isDestroyed()) {
    companionCursorWin = createCompanionCursorWindow();
    lastBuddyX = Number.NaN;
    lastBuddyY = Number.NaN;
    buddyFailCount = 0;
  }
  if (cursorBuddyInterval) return;

  buddyTick = 0;
  cursorBuddyInterval = setInterval(() => {
    if (!companionCursorWin || companionCursorWin.isDestroyed()) {
      // Auto-heal destroyed window
      if (settings.get("cursorBuddyEnabled") !== false) {
        companionCursorWin = createCompanionCursorWindow();
        lastBuddyX = Number.NaN;
        lastBuddyY = Number.NaN;
      }
      return;
    }

    try {
      const point = screen.getCursorScreenPoint();
      const pos = clampBuddyPos(point.x + cfg.offsetX, point.y + cfg.offsetY);
      const eps = cfg.moveEpsilon;

      // Skip no-op moves (reduces flicker / stuck-redraw bugs on Windows)
      if (
        !Number.isNaN(lastBuddyX) &&
        Math.abs(pos.x - lastBuddyX) < eps &&
        Math.abs(pos.y - lastBuddyY) < eps
      ) {
        // still promote occasionally so taskbar/apps don't bury us
        buddyTick++;
        if (buddyTick % cfg.promoteEveryTicks === 0) {
          promoteCompanionCursor(companionCursorWin);
        }
        return;
      }

      lastBuddyX = pos.x;
      lastBuddyY = pos.y;
      // setBounds is more reliable than setPosition for transparent topmost wins
      companionCursorWin.setBounds(
        { x: pos.x, y: pos.y, width: cfg.width, height: cfg.height },
        false
      );

      buddyTick++;
      if (buddyTick % cfg.promoteEveryTicks === 0) {
        promoteCompanionCursor(companionCursorWin);
      }
      buddyFailCount = 0;
    } catch (err) {
      buddyFailCount++;
      if (buddyFailCount >= 30) {
        console.warn(
          "[Neo] Companion cursor failed repeatedly — recreating",
          err instanceof Error ? err.message : err
        );
        try {
          companionCursorWin.destroy();
        } catch {
          /* ignore */
        }
        companionCursorWin = null;
        buddyFailCount = 0;
      }
    }
  }, cfg.followMs);
}

function stopCursorBuddy(): void {
  if (cursorBuddyInterval) {
    clearInterval(cursorBuddyInterval);
    cursorBuddyInterval = null;
  }
  if (companionCursorWin && !companionCursorWin.isDestroyed()) {
    try {
      companionCursorWin.destroy();
    } catch {
      /* ignore */
    }
  }
  companionCursorWin = null;
  lastBuddyX = Number.NaN;
  lastBuddyY = Number.NaN;
}

/** Broadcast listening / thinking / speaking visual to companion cursor widget. */
function broadcastCompanionVisual(
  state: "idle" | "listening" | "thinking" | "speaking"
): void {
  if (companionCursorWin && !companionCursorWin.isDestroyed()) {
    companionCursorWin.webContents.send("companion:visual-state", state);
  }
  // Do NOT spam every window with visual-state (avoids overlay/chat fighting state)
}

(global as unknown as {
  __broadcastCompanionVisual?: typeof broadcastCompanionVisual;
}).__broadcastCompanionVisual = broadcastCompanionVisual;

function createOverlayWindows(): BrowserWindow[] {
  return screen.getAllDisplays().map((display, i) => createOverlayWindow(display, i));
}

function createOverlayWindow(
  display: Electron.Display,
  displayIndex: number
): BrowserWindow {
  const { x, y, width, height } = display.bounds;

  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    show: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.setIgnoreMouseEvents(true, { forward: true });
  win.setAlwaysOnTop(true, "screen-saver");
  win.loadFile(
    path.join(__dirname, "..", "..", "src", "renderer", "overlay", "index.html")
  );

  win.webContents.on("console-message", (details) => {
    console.log(`[overlay${displayIndex}:${details.level}] ${details.message} (line ${details.lineNumber})`);
  });

  win.once("ready-to-show", () => {
    win.showInactive();
    win.setAlwaysOnTop(true, "screen-saver");
    win.setIgnoreMouseEvents(true, { forward: true });
    console.log(`[Neo] Overlay ${displayIndex} status chip only (no cursor)`);
  });

  win.webContents.once("did-finish-load", () => {
    if (!win.isDestroyed() && !win.isVisible()) {
      win.showInactive();
      win.setAlwaysOnTop(true, "screen-saver");
    }
  });

  return win;
}

function createChatWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 420,
    height: 640,
    minWidth: 360,
    minHeight: 480,
    frame: false,
    transparent: false,
    resizable: true,
    show: false,
    alwaysOnTop: settings.get("alwaysOnTop"),
    skipTaskbar: false,
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadFile(
    path.join(__dirname, "..", "..", "src", "renderer", "chat", "index.html")
  );

  win.once("ready-to-show", () => {
    win.show();
    if (settings.get("alwaysOnTop")) {
      win.setAlwaysOnTop(true, "screen-saver");
      setTimeout(() => {
        if (!win.isDestroyed() && settings.get("alwaysOnTop")) {
          win.setAlwaysOnTop(true, "screen-saver");
        }
      }, 400);
    }
  });

  return win;
}

function showSettingsWindow(): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 720,
    height: 680,
    minWidth: 560,
    minHeight: 520,
    title: "Neo Settings & Local Engines",
    backgroundColor: "#0f172a",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.loadFile(path.join(__dirname, "..", "..", "src", "renderer", "settings", "index.html"));
  settingsWindow.webContents.once("did-finish-load", () => console.log("[Neo] Settings local-engine readiness UI loaded"));
  settingsWindow.on("closed", () => { settingsWindow = null; });
}
async function ensureChatWindowReady(): Promise<void> {
  if (chatWindow && !chatWindow.isDestroyed()) {
    if (chatWindow.isMinimized()) chatWindow.restore();
    chatWindow.show();
    return;
  }

  chatWindow = createChatWindow();
  chatWindow.on("closed", () => {
    chatWindow = null;
  });

  await new Promise<void>((resolve) => {
    if (!chatWindow || chatWindow.isDestroyed()) {
      resolve();
      return;
    }
    if (!chatWindow.webContents.isLoading()) {
      setTimeout(() => resolve(), 250);
      return;
    }
    chatWindow.webContents.once("did-finish-load", () => {
      setTimeout(() => resolve(), 250);
    });
  });
}

function setupIPC(): void {
  ipcMain.handle("chat:query", async (_event, text: string) => {
    try {
      return await companion.processQuery(text);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(msg);
    }
  });

  ipcMain.handle("local:readiness", async () => {
    const [native, stt, kokoro, vad] = await Promise.all([
      nativeCore?.request("health", {}, 1500).catch(() => null) ?? null,
      localSttWorker().start().catch(() => null),
      kokoroWorker().start().catch(() => null),
      vadWorker().start().catch(() => null),
    ]);
    const sttResult = stt?.result as { offlineReady?: boolean; reason?: string } | undefined;
    const kokoroResult = kokoro?.result as { offlineReady?: boolean; reason?: string } | undefined;
    const vadResult = vad?.result as { offlineReady?: boolean; reason?: string } | undefined;
    const planner = localPlanner().status();
    const vlm = localVlm().status();
    return {
      native: { ready: native?.success === true, reason: native?.success ? undefined : "unavailable" },
      stt: { ready: stt?.success === true && sttResult?.offlineReady === true, reason: sttResult?.reason || stt?.structuredError?.code },
      vad: { ready: vad?.success === true && vadResult?.offlineReady === true, reason: vadResult?.reason || vad?.structuredError?.code },
      planner: { ready: planner.available, reason: planner.reason },
      vision: { ready: vlm.available, reason: vlm.reason },
      tts: { ready: kokoro?.success === true && kokoroResult?.offlineReady === true, reason: kokoroResult?.reason || kokoro?.structuredError?.code, fallback: "Windows SAPI" },
    };
  });
  ipcMain.handle("verification:state", async () => {
    const [foreground, audioState, ttsState] = await Promise.all([
      nativeCore?.request<{ hwnd: string }>("get_foreground_window", {}, 1000).catch(() => null) ?? null,
      nativeCore?.request<{ deviceId?: string }>("get_audio_state", {}, 1000).catch(() => null) ?? null,
      nativeCore?.request<{ speaking?: boolean }>("get_tts_state", {}, 1000).catch(() => null) ?? null,
    ]);
    return {
      ...verificationSnapshot(),
      foregroundHwnd: foreground?.result?.hwnd || null,
      selectedMicrophone: audioState?.result?.deviceId || "default",
      ttsState: ttsState?.result?.speaking ? "speaking" : verificationSnapshot().ttsState,
      sessionId: companion.getVerificationSessionId(),
    };
  });
  ipcMain.handle("verification:continue", () => ({ continued: continueStep() }));
  ipcMain.handle("verification:cancel", () => { const waitingCancelled = cancelStep(); companion.cancelActiveTask(); return { cancelled: true, waitingCancelled }; });
  ipcMain.handle("diagnostics:status", () => audioCapture.diagnosticsStatus());
  ipcMain.handle("diagnostics:clear", () => audioCapture.clearDiagnostics());
  ipcMain.handle("diagnostics:devices", () => audioCapture.listDiagnosticDevices());
  ipcMain.handle("diagnostics:micStart", (_event, deviceId?: string) => audioCapture.startDiagnosticMicTest(deviceId));
  ipcMain.handle("diagnostics:micStop", () => audioCapture.stopDiagnosticMicTest());
  ipcMain.handle("diagnostics:play", (_event, kind: "raw" | "processed") => audioCapture.playDiagnosticMicTest(kind));
  ipcMain.handle("diagnostics:stopPlayback", () => audioCapture.stopDiagnosticPlayback());
  ipcMain.handle("conversation:list", () => companion.listConversations());
  ipcMain.handle("conversation:new", (_event, title?: string) => companion.newConversation(title));
  ipcMain.handle("conversation:resume", (_event, sessionId: string) => companion.resumeConversation(sessionId));
  ipcMain.handle("conversation:rename", (_event, sessionId: string, title: string) => companion.renameConversation(sessionId, title));
  ipcMain.handle("conversation:delete", (_event, sessionId: string) => companion.deleteConversation(sessionId));
  ipcMain.handle("conversation:mode", (_event, memoryEnabled: boolean, privateSession: boolean) => companion.setMemoryMode(memoryEnabled, privateSession));
  ipcMain.handle("conversation:clearAll", () => companion.clearAllConversations());
  ipcMain.handle("conversation:export", async (_event, sessionId: string) => {
    const snapshot = await companion.exportConversation(sessionId);
    const safeTitle = snapshot.session.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").slice(0, 80) || "Neo conversation";
    const owner = settingsWindow && !settingsWindow.isDestroyed() ? settingsWindow : chatWindow && !chatWindow.isDestroyed() ? chatWindow : undefined;
    const choice = owner
      ? await dialog.showSaveDialog(owner, { title: "Export Neo conversation", defaultPath: `${safeTitle}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] })
      : await dialog.showSaveDialog({ title: "Export Neo conversation", defaultPath: `${safeTitle}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] });
    if (choice.canceled || !choice.filePath) return { exported: false, canceled: true };
    const markdown = [`# ${snapshot.session.title}`, "", `Exported: ${new Date().toISOString()}`, "", ...snapshot.messages.flatMap(message => [`## ${message.role === "user" ? "You" : "Neo"}`, "", message.content, ""])].join("\n");
    fs.writeFileSync(choice.filePath, markdown, "utf8");
    return { exported: true, canceled: false };
  });
  ipcMain.handle("settings:migrationStatus", () => settings.getMigrationStatus());
  ipcMain.handle("settings:cleanupLegacy", async () => {
    const status = settings.getMigrationStatus();
    if (!status?.cleanupAvailable) return { cleaned: false, reason: "unavailable" };
    const owner = settingsWindow && !settingsWindow.isDestroyed() ? settingsWindow : undefined;
    const choice = owner
      ? await dialog.showMessageBox(owner, { type: "warning", buttons: ["Keep legacy data", "Delete legacy data"], defaultId: 0, cancelId: 0, title: "Delete legacy Neo-compatible data?", message: "Neo already copied compatible UX settings. Delete the old application data directory? This cannot be undone." })
      : await dialog.showMessageBox({ type: "warning", buttons: ["Keep legacy data", "Delete legacy data"], defaultId: 0, cancelId: 0, title: "Delete legacy Neo-compatible data?", message: "Neo already copied compatible UX settings. Delete the old application data directory? This cannot be undone." });
    if (choice.response !== 1) return { cleaned: false, reason: "cancelled" };
    return { cleaned: settings.cleanupLegacyData() };
  });  ipcMain.handle("settings:getAll", () => settings.getAll());
  ipcMain.handle("settings:set", (_event, key: string, value: unknown) => {
    settings.set(key as keyof ReturnType<typeof settings.getAll>, value as never);
    if (key === "alwaysOnTop" && chatWindow && !chatWindow.isDestroyed()) {
      chatWindow.setAlwaysOnTop(!!value, "screen-saver");
    }
    if (key === "cursorBuddyEnabled") {
      if (value) startCursorBuddy();
      else stopCursorBuddy();
    }
  });

  ipcMain.handle("shell:openExternal", (_event, url: string) => {
    if (url.startsWith("https://")) {
      shell.openExternal(url);
    }
  });

  ipcMain.handle("window:minimize", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipcMain.handle("window:close", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
}

function rebuildOverlays(): void {
  for (const w of overlayWindows) {
    if (!w.isDestroyed()) w.destroy();
  }
  overlayWindows = createOverlayWindows();
  companion = new CompanionManager(settings, overlayWindows);
  circleExplain.setCompanion(companion);
}

app.whenReady().then(() => {
  const startupConfig = neoConfig();
  app.dock?.hide?.();

  if (startupConfig.nativeCore.enabled) {
    nativeCore = new NativeCoreClient();
    setActiveNativeCore(nativeCore);
    nativeCore.on("error", error => console.error("[Neo] Native core error:", error.message));
    void nativeCore.start().then(response => {
      if (!response.success) throw new Error(response.structuredError?.message || "health failed");
      console.log("[Neo] Native core healthy", response.result);
    }).catch(error => console.error("[Neo] Native core unavailable:", error.message));
  }

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed =
      permission === "media" ||
      (permission as string) === "microphone" ||
      (permission as string) === "audioCapture";
    callback(allowed);
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return (
      permission === "media" ||
      (permission as string) === "microphone" ||
      (permission as string) === "audioCapture"
    );
  });

  overlayWindows = createOverlayWindows();
  companion = new CompanionManager(settings, overlayWindows);
  circleExplain.setCompanion(companion);

  audioCapture = new AudioCapture(settings);
  audioCapture.setCompanion(companion);

  setupIPC();

  createTray({
    onChat: () => {
      void ensureChatWindowReady().then(() => {
        if (chatWindow && !chatWindow.isDestroyed()) chatWindow.focus();
      });
    },
    onSettings: () => showSettingsWindow(),
    onQuit: () => app.quit(),
  });
  if (process.argv.includes("--settings")) showSettingsWindow();

  const hotkeyManager = new HotkeyManager(settings);
  hotkeyManager.setEnsureChatReady(ensureChatWindowReady);
  hotkeyManager.setNativeCaptureHandler((wavPath, dictation, metadata) => audioCapture.processNativeCapture(wavPath, dictation, { sourceDeviceId: metadata.deviceId, nativeFormatTag: metadata.nativeFormatTag, nativeBitsPerSample: metadata.nativeBitsPerSample, packets: metadata.packets, silentPackets: metadata.silentPackets, droppedFrames: 0 }));
  hotkeyManager.register();

  chatWindow = createChatWindow();
  chatWindow.on("closed", () => {
    chatWindow = null;
  });

  // Companion cursor — always try to start unless user explicitly disabled
  const buddyOn = settings.get("cursorBuddyEnabled") !== false;
  if (buddyOn) {
    startCursorBuddy();
    broadcastCompanionVisual("idle");
    // Re-assert after a moment (Windows can drop transparent topmost windows)
    setTimeout(() => {
      if (companionCursorWin && !companionCursorWin.isDestroyed()) {
        promoteCompanionCursor(companionCursorWin);
      } else if (settings.get("cursorBuddyEnabled") !== false) {
        startCursorBuddy();
      }
    }, 800);
  }

  // Ctrl + circle brush → explain region
  circleExplain.start();

  // Display changes: rebuild overlays so bounds stay correct (cursor clamp uses live screen API)
  screen.on("display-metrics-changed", () => {
    rebuildOverlays();
    circleExplain.setCompanion(companion);
    lastBuddyX = Number.NaN;
    lastBuddyY = Number.NaN;
  });
  screen.on("display-added", () => {
    rebuildOverlays();
    circleExplain.setCompanion(companion);
  });
  screen.on("display-removed", () => {
    rebuildOverlays();
    circleExplain.setCompanion(companion);
  });

  const cfg = neoConfig();
  const ptt = settings.get("pushToTalkHotkey") || "Ctrl+Shift";
  console.log("============================================================");
  console.log(`[Neo] BUILD=${cfg.buildId}  (forward mark)`);
  console.log(
    `[Neo] config.buildId=${cfg.buildId} Voice: ${ptt}+Space. STT=${settings.get("transcriptionProvider")} TTS=${settings.get("ttsEnabled") ? settings.get("ttsProvider") : "off"}`
  );
  console.log(
    `[Neo] Buddy offset DIP=(${cfg.cursor.offsetX},${cfg.cursor.offsetY}) | vision uiaOnly=${cfg.vision.uiaOnlyActions}`
  );
  const circleVk = cfg.circleExplain.modifierVk;
  const circleName =
    circleVk === 0x12 ? "Alt" : circleVk === 0x11 ? "Ctrl" : `VK_0x${circleVk.toString(16)}`;
  console.log(
    `[Neo] Hotkeys: PTT=${ptt}+Space | Circle=hold ${circleName} alone (solo=${cfg.circleExplain.requireSolo}) — chords do not arm circle`
  );
  console.log("============================================================");
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("[Neo] Startup failed:", message);
  if (process.env.NEO_STARTUP_ERROR_DIALOG !== "false") {
    try { dialog.showErrorBox("Neo could not start", message); } catch { /* console remains authoritative */ }
  }
  app.exit(1);
});

app.on("will-quit", () => {
  void nativeCore?.stop();
  void stopLocalSttWorker();
  void stopLocalPlanner();
  void stopLocalVlm();
  void stopKokoroWorker();
  void stopVadWorker();
  setActiveNativeCore(null);
  stopCursorBuddy();
  circleExplain.stop();
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  // Keep app in tray.
});
