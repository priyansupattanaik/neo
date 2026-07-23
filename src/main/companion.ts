import { BrowserWindow } from "electron";
import {
  ScreenCapture,
  ScreenshotResult,
  cropDisplayRect,
  cropScreenshotRegion,
  mapCursorToScreens,
} from "./screenshot";
import { SettingsStore } from "./settings";
import {
  NvidiaNimService,
  RememberedEntity,
  GroundedTarget,
  stripPointTags,
  isBrokenVisionAnswer,
  GroundedResponse,
} from "../services/nvidia-nim";
import { createTTSProvider } from "../services/tts/interface";
import { cleanSpeechText } from "../services/tts/text-cleanup";
import { localPlanner } from "../services/local-planner";
import { localVlm } from "../services/local-vlm";
import { classifyIntent, AgentIntent } from "../agents/intent";
import { logCrewAgent, stageLabel } from "../agents/crew";
import {
  isMultiStepCommand,
  isScreenReasoningRequest,
  planTaskHeuristic,
} from "../agents/planner";
import {
  formatAgencyAnswer,
  runAgencyAgent,
} from "../agents/agency/runtime";
import type { ToolCall, ToolName } from "../agents/tools";
import {
  closeActiveWindow,
  displayLocalToAbsolute,
} from "./input-control";
import { clickAt, clearOverlayPointer, flyPointerTo } from "./pointer";
import {
  applyDisplaySpaceHeuristics,
  applyImageSpaceHeuristics,
} from "./ui-heuristics";
import {
  formatUiaForPrompt,
  invokeUiaElement,
  matchUiaElement,
  mergeOcrAsElements,
  scanUiAutomation,
  UiaElement,
} from "./uia";
import { scanScreenOcr } from "./ocr";
import { neoConfig } from "../config/neo-config";

import { ConversationMemory, MemoryMessage, MemorySession } from "./conversation-memory";
import { beginTrace, currentTraceId } from "./trace";
import { updateVerificationState } from "./verification-state";
import { redactForLog } from "./logging";
import {
  getAgencyManager,
  type AgencyAgentSummary,
} from "../agents/agency";
// Accurate path: UIA/OCR identify real controls; InvokePattern clicks them.
// Multi-step: ReAct (default) or linear executor when NEO_REACT=false — no vision.
// Anti-hallucination: free VL pixel clicks only when NEO_UIA_ONLY_ACTIONS=false
// and confidence thresholds pass (default allows VL as fallback, prefers UIA).

interface ConversationEntry {
  role: "user" | "assistant";
  content: string;
}

function cfg() {
  return neoConfig();
}

/**
 * Multi-agent orchestrator (CrewAI-style, pure TypeScript — no Python dependency).
 *
 * Agents:
 *   Intent  — free local classifier (describe / find / click / task / chat)
 *   Plan    — multi-step heuristic planner (open → search → play)
 *   Perceive — vision grounding (only when single-step UI help needs it)
 *   Act     — UIA/mouse + multi-step executor
 *   Speak   — TTS
 *
 * Latency rules:
 *   - Multi-step tasks: no screenshot/LLM — plan + OS actions only
 *   - Strong UIA match on find/click: skip screenshot/LLM
 *   - describe/chat: skip refine/verify
 *   - Hide Neo UI before capture
 */
export class CompanionManager {
  private settings: SettingsStore;
  private screenCapture: ScreenCapture;
  private conversationHistory: ConversationEntry[] = [];
  private durableMemory: ConversationMemory;
  private entityMemory: RememberedEntity[] = [];
  private overlayWindows: BrowserWindow[] = [];
  private turnCounter = 0;
  private activeRequestGeneration = 0;
  private pendingClarification: { resumeCommand: string } | null = null;

  constructor(settings: SettingsStore, overlayWindows: BrowserWindow[]) {
    this.settings = settings;
    this.durableMemory = new ConversationMemory(settings.get("memoryEnabled"), settings.get("privateSession"));
    this.screenCapture = new ScreenCapture();
    this.overlayWindows = overlayWindows;
    // Drop poisoned history from earlier broken vision answers on process start.
    this.conversationHistory = [];
    this.entityMemory = [];
  }

  private canUseCloud(): boolean {
    return !this.settings.isHipaaMode() && this.settings.isConfigured();
  }

  private getAI(): NvidiaNimService {
    if (!this.canUseCloud()) throw new Error("Cloud vision is disabled in local-only privacy mode");
    return new NvidiaNimService(this.settings);
  }

  private broadcastStage(stage: string, label: string): void {
    updateVerificationState({ stage, error: stage === "error" ? label : null, ...(stage === "speaking" ? { ttsState: "speaking" } : stage === "done" ? { ttsState: "idle" } : {}) });
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send("companion:stage", { stage, label });
      }
    }
    // Companion cursor: idle | listening | thinking | speaking
    const visual =
      stage === "recording" || stage === "transcribing"
        ? "listening"
        : stage === "speaking"
          ? "speaking"
          : stage === "done"
            ? "idle"
            : "thinking";
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send("companion:visual-state", visual);
      }
    }
  }

  private broadcastThinking(_active: boolean, label?: string): void {
    if (label) this.broadcastStage("thinking", label);
  }

  private async rememberTurn(user: string, assistant: string): Promise<void> {
    this.conversationHistory.push({ role: "user", content: user });
    this.conversationHistory.push({ role: "assistant", content: assistant });
    this.conversationHistory = this.conversationHistory.slice(-48);
    try {
      await this.durableMemory.record(user, assistant);
      const fact = extractUserFact(user);
      if (fact) await this.durableMemory.upsertEntity(fact.name, fact.type, fact.value, 0.9);
      if (this.turnCounter > 0 && this.turnCounter % 6 === 0) {
        const summary = buildDeterministicSummary(this.conversationHistory);
        if (summary) void this.durableMemory.updateSummary(summary).catch(error => console.warn("[Neo] Could not update session summary:", error));
      }
    } catch (error) { console.warn("[Neo] Could not persist conversation turn:", error instanceof Error ? error.message : error); }
  }
  /**
   * Process a user query through the multi-agent crew.
   */
  async processQuery(transcript: string): Promise<string> {
    if (!currentTraceId()) beginTrace();
    const requestGeneration = ++this.activeRequestGeneration;
    const restoredHistory = await this.durableMemory.load();
    const restoredContext = this.durableMemory.getContextSnapshot();
    if (restoredContext?.activeTask) updateVerificationState({ plan: [`Recovered active task: ${restoredContext.activeTask.originalRequest}`, ...restoredContext.activeTask.steps.map(step => `${step.ordinal}. ${step.tool}: ${step.status}`)], loopCount: restoredContext.activeTask.currentStep });
    // Backend memory only — agent recalls past turns; chat UI stays session-local.
    if (this.conversationHistory.length === 0 && restoredHistory.length) this.conversationHistory = restoredHistory;
    let trimmed = (transcript || "").trim();
    updateVerificationState({ traceId: currentTraceId() || null, transcript: trimmed, dryRun: cfg().react.dryRun, stepThrough: cfg().react.stepThrough, sessionId: this.durableMemory.getSessionId(), sttModel: cfg().localAudio.sttModel, loopCount: 0, activeTool: "", verificationResult: "", error: null });
    if (!trimmed) {
      return "I didn't catch that — try again.";
    }
    // Semantic FTS recall — short timeout so voice/chat never hangs on memory
    const memoryRecall = await Promise.race([
      this.durableMemory.recallForQuery(trimmed).catch(() => ""),
      new Promise<string>((resolve) => setTimeout(() => resolve(""), 600)),
    ]);
    if (this.pendingClarification && /^(?:yes|continue|proceed|do that|open it|next)$/i.test(trimmed)) {
      trimmed = this.pendingClarification.resumeCommand;
      this.pendingClarification = null;
    } else if (this.pendingClarification && /^(?:no|stop|cancel)$/i.test(trimmed)) {
      this.pendingClarification = null;
      const answer = "Okay, I stopped that task.";
      await this.rememberTurn(trimmed, answer);
      return (await this.finishWithSpeech(answer)).answer;
    }

    // Identity is local, instant, and independent of a vision provider.
    if (/\b(who are you|what(?:'s| is) your name|tell me your name)\b/i.test(trimmed)) {
      const answer =
        "I'm Neo — your lively screen companion. I can understand what is visible, explain or solve what you circle, point to controls, and carry out clear desktop actions. Say “list agents” for the Agency roster.";
      await this.rememberTurn(trimmed, answer);
      const spoken = await this.finishWithSpeech(answer);
      return spoken.answer;
    }

    // Agency management (list / activate / deactivate) — no LLM, no OS actions
    const agencyCmd = getAgencyManager().parseCommand(trimmed);
    if (agencyCmd) {
      const mgr = getAgencyManager();
      let answer: string;
      if (agencyCmd.type === "list") answer = mgr.formatList();
      else if (agencyCmd.type === "help") answer = mgr.formatHelp();
      else if (agencyCmd.type === "status") answer = mgr.formatStatus();
      else if (agencyCmd.type === "deactivate") {
        mgr.deactivate();
        answer = "Consult agent cleared. Desktop runtime crew is still on.";
      } else {
        const result = mgr.activate(agencyCmd.query);
        answer = result.ok && result.agent
          ? mgr.formatActivate(result.agent)
          : result.error || "Could not activate agent.";
      }
      await this.rememberTurn(trimmed, answer);
      return (await this.finishWithSpeech(answer)).answer;
    }

    // Executor path (multi-step / open / type) skips vision — no API key required.
    const intentResult = classifyIntent(trimmed);
    const screenReasoning = isScreenReasoningRequest(trimmed);
    const planPreview = planTaskHeuristic(trimmed);
    if (planPreview.clarification) {
      this.pendingClarification = planPreview.resumeCommand ? { resumeCommand: planPreview.resumeCommand } : null;
      await this.rememberTurn(trimmed, planPreview.clarification);
      return (await this.finishWithSpeech(planPreview.clarification)).answer;
    }
    updateVerificationState({ intent: intentResult.intent, plan: planPreview.steps.map(step => `${step.op}: ${step.label}`), coordinateActionAllowed: !cfg().vision.uiaOnlyActions, vlmUsed: false });
    const useExecutor =
      planPreview.useExecutor ||
      intentResult.intent === "task" ||
      isMultiStepCommand(trimmed) ||
      planPreview.multi;

    // Consult-mode Agency agent: text advice only (never OS control)
    if (
      !useExecutor &&
      intentResult.intent === "chat" &&
      !screenReasoning
    ) {
      const consult = getAgencyManager().getActive();
      if (consult?.mode === "consult" && consult.systemPrompt) {
        if (!this.canUseCloud()) {
          const answer =
            `Active agent: ${consult.name}. Cloud chat is required for consult personas. ` +
            `Desktop commands still work offline via Neo runtime. Or set NVIDIA/GROQ keys in .env.`;
          await this.rememberTurn(trimmed, answer);
          return (await this.finishWithSpeech(answer)).answer;
        }
        this.broadcastStage("thinking", `${consult.name}…`);
        try {
          const answer = await this.getAI().textChat({
            system: consult.systemPrompt,
            user: trimmed,
            history: this.conversationHistory.slice(-8),
          });
          const safe =
            (answer || "").trim() ||
            `${consult.name} had nothing to add. Try a more specific question.`;
          await this.rememberTurn(trimmed, safe);
          return (await this.finishWithSpeech(safe)).answer;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          const answer = `Consult agent failed (${msg}). Desktop runtime is still available for open/click/type.`;
          await this.rememberTurn(trimmed, answer);
          return (await this.finishWithSpeech(answer)).answer;
        }
      }
    }

    if (!useExecutor && !this.canUseCloud() && !localVlm().status().available) {
      throw new Error(
        "Local vision is not installed. Configure NEO_LLAMA_SERVER and NEO_VLM_MODEL, or explicitly configure a cloud vision provider."
      );
    }

    const hidden: BrowserWindow[] = [];
    let keepSpeakingVisual = false;
    try {
      this.turnCounter += 1;

      // --- Agent 1: IntentAgent (free router) ---
      logCrewAgent(
        "Intent",
        `${intentResult.intent} (${intentResult.reason}) wantsClick=${intentResult.wantsClick}`
      );
      this.broadcastStage("thinking", stageLabel("intent", intentResult.intent));
      this.broadcastThinking(true, intentLabel(intentResult.intent));

      // --- AGENCY PATH: Orchestrator + specialists (replaces ReAct) ---
      if (useExecutor) {
        const plan = planPreview;
        const persistedTaskId = await this.durableMemory.beginTask(trimmed).catch(error => { console.warn("[Neo] Could not persist active task:", error); return null; });
        logCrewAgent(
          "Orchestrator",
          `${plan.steps.length} steps multi=${plan.multi} — ${plan.reason}`
        );
        for (const s of plan.steps) {
          logCrewAgent("Plan", `  ${s.id}. ${s.op}: ${s.label}`);
        }

        this.broadcastStage("acting", "Agency orchestrator planning…");
        const autoClick = this.settings.get("autoClickEnabled") !== false;

        let answer: string;
        {
          const plannerStatus = localPlanner().status();
          const usePlanner =
            cfg().react?.llmReplan !== false &&
            (plannerStatus.available ||
              (cfg().react?.cloudReplan === true && this.canUseCloud()));
          const agencyResult = await runAgencyAgent(trimmed, {
            autoClick,
            isCancelled: () => requestGeneration !== this.activeRequestGeneration,
            maxSteps: cfg().react?.maxSteps ?? 10,
            onStep: ({ index, total, label, phase, agentId }) => {
              updateVerificationState({ loopCount: index, activeTool: phase === "act" ? label : `${phase}: ${label}` });
              this.broadcastStage(
                "acting",
                phase === "observe"
                  ? `Observing… (${index}/${total})`
                  : phase === "recover"
                    ? `Recovering: ${label}`
                    : phase === "done"
                      ? "Finishing…"
                      : `${agentId || "agent"} · ${index}/${total}: ${label}`
              );
              this.broadcastThinking(true, label);
            },
            planNext: usePlanner
              ? async ({ goal, history, observation }) => {
                  const params = {
                    goal,
                    historyLines: history.map(
                      (h) =>
                        `${h.result.ok ? "OK" : "FAIL"} ${h.call.tool}: ${h.result.detail}`
                    ),
                    observation: `windows=[${observation.windowTitles.join("; ")}] names=[${observation.topNames.slice(0, 16).join(", ")}] count=${observation.elementCount}`,
                  };
                  let next = await localPlanner().plan(params).catch((error) => {
                    logCrewAgent("Plan", `local planner unavailable: ${error instanceof Error ? error.message : error}`);
                    return null;
                  });
                  if (!next && cfg().react?.cloudReplan === true && this.canUseCloud()) {
                    next = await this.getAI().planReactNext(params);
                  }
                  if (!next) return null;
                  const tool = next.tool as ToolName;
                  const allowed: ToolName[] = [
                    "open_path",
                    "open_app",
                    "open_url",
                    "focus_window",
                    "click_uia",
                    "type_text",
                    "hotkey",
                    "wait",
                    "observe",
                    "done",
                  ];
                  if (!allowed.includes(tool)) return null;
                  return {
                    tool,
                    label: next.label,
                    args: next.args,
                  } as ToolCall;
                }
              : undefined,
          });
          if (persistedTaskId) {
            for (const step of agencyResult.steps) await this.durableMemory.recordTaskStep(persistedTaskId, step.index, step.call.tool, step.call.args, step.verified ? "complete" : step.result.data?.cancelled ? "cancelled" : "failed", step.observation, { verified: step.verified, note: step.note, agentId: step.agentId }, step.result.ok ? {} : { detail: step.result.detail });
            const cancelled = agencyResult.steps.some(step => step.result.data?.cancelled === true);
            await this.durableMemory.finishTask(persistedTaskId, cancelled ? "cancelled" : agencyResult.ok ? "complete" : "failed", agencyResult.steps.length);
            for (const step of agencyResult.steps) await this.durableMemory.recordAction(step.call.tool, String(step.result.data?.targetSignature || step.result.data?.name || "none"), `${step.verified ? "verified" : "unverified"}: ${step.result.detail}`);
          }
          const last = agencyResult.steps.at(-1);
          updateVerificationState({ verificationResult: last ? `${last.verified ? "PASS" : "FAIL"}: ${last.result.detail}` : "no action", foregroundHwnd: agencyResult.finalObservation?.foreground?.hwnd || null });
          answer = formatAgencyAnswer(trimmed, agencyResult);
        }

        await this.rememberTurn(trimmed, answer);

        const spoken = await this.finishWithSpeech(answer);
        keepSpeakingVisual = spoken.speaking;
        return spoken.answer;
      }

      if (!this.canUseCloud() && !localVlm().status().available) {
        throw new Error(
          "Local vision is not installed. Configure NEO_LLAMA_SERVER and NEO_VLM_MODEL, or explicitly configure a cloud vision provider."
        );
      }

      // --- FAST PATH: UIA first (skip screenshot/OCR/LLM when catalog match is strong) ---
      const { uia: uiaCfg, vision, history } = cfg();
      this.broadcastStage("querying", "Reading UI controls…");
      let uia = await scanUiAutomation({ maxElements: uiaCfg.maxElements });
      logCrewAgent(
        "Perceive",
        `UIA elements=${uia.elements.length} ms=${uia.ms}${uia.error ? ` err=${uia.error}` : ""}`
      );

      let screenshots: ScreenshotResult[] = [];
      let uiaHitEarly: UiaElement | null = null;
      let uiaHitScore: number | null = null;
      if (
        (intentResult.intent === "click" || intentResult.intent === "find") &&
        uia.elements.length > 0
      ) {
        const localEarly = matchUiaElement(trimmed, uia.elements);
        if (localEarly && localEarly.score >= uiaCfg.fastMatchScore) {
          uiaHitEarly = localEarly.element;
          uiaHitScore = localEarly.score;
          logCrewAgent(
            "Perceive",
            `FAST match score=${localEarly.score} "${localEarly.element.name}" (no screenshot/LLM)`
          );
        }
      }

      // Slow path only when needed
      if (!uiaHitEarly) {
        this.broadcastStage("capturing", "Reading your screen…");
        hideNeoWindows(hidden);
        await sleep(16);
        screenshots = await this.screenCapture.captureAllScreens();
        if (screenshots.length === 0) {
          restoreWindows(hidden);
          throw new Error("Could not capture any screens.");
        }

        const namedCount = uia.elements.filter(
          (e) => e.name && !e.name.startsWith("(")
        ).length;
        if (
          ((intentResult.intent === "click" || intentResult.intent === "find") && namedCount < 10) ||
          screenReasoning
        ) {
          this.broadcastStage("querying", "Reading on-screen text…");
          try {
            const ocr = await scanScreenOcr({ maxBoxes: 40 });
            if (ocr.boxes.length) {
              uia = {
                ...uia,
                elements: mergeOcrAsElements(uia.elements, ocr.boxes),
              };
              logCrewAgent("Perceive", `OCR boxes=${ocr.boxes.length} ms=${ocr.ms}`);
            }
          } catch (err) {
            logCrewAgent(
              "Perceive",
              `OCR skipped: ${err instanceof Error ? err.message : err}`
            );
          }
        }
      }

      const uiaCatalog = formatUiaForPrompt(uia.elements, 90);
      // Recent turns + FTS semantic hits (backend memory — not shown in chat UI)
      const historyForModel: ConversationEntry[] = [
        ...(memoryRecall
          ? [{ role: "user" as const, content: `[Memory recall]\n${memoryRecall}` }, { role: "assistant" as const, content: "I'll use those past facts when relevant." }]
          : []),
        ...this.conversationHistory.slice(-history.maxConversationTurns * 2),
      ];

      // --- Agent 2: PerceiveAgent ---
      this.broadcastStage("querying", stageLabel("perceive", intentResult.intent));
      this.broadcastThinking(true, "Matching what you asked…");
      const ai = this.canUseCloud() ? this.getAI() : null;

      let grounded: GroundedResponse = {
        answer: "",
        status: "chat",
        action: "none",
        targets: [],
        reasoning: "",
        candidatesConsidered: [],
        rawText: "",
      };
      /** Real accessible/OCR element — preferred over VL pixel guesses. */
      let uiaHit: UiaElement | null = uiaHitEarly;

      if (uiaHit) {
        grounded = {
          answer:
            intentResult.intent === "click"
              ? `I'll click “${uiaHit.name}”.`
              : `“${uiaHit.name}” is here.`,
          status: "found",
          action: intentResult.intent === "click" ? "click" : "point",
          targets: [
            {
              screen: 0,
              x: uiaHit.cx,
              y: uiaHit.cy,
              label: uiaHit.name || uiaHit.type,
              matchReason: "fast-uia",
              confidence: 0.92,
            },
          ],
          reasoning: "Fast UIA catalog match (no vision call)",
          candidatesConsidered: [],
          rawText: "",
          elementId: uiaHit.id,
        };
      }

      if (!uiaHit) {
        updateVerificationState({ vlmUsed: true });
        const cursorAbs = this.screenCapture.getCursorPosition();
        const cursorOnScreens = mapCursorToScreens(cursorAbs, screenshots);
        const extractedScreenText = uia.elements.map(element => element.name).filter(Boolean).join("\n");
        if (screenReasoning && looksLikeQuestionText(extractedScreenText) && localPlanner().status().available) {
          logCrewAgent("Perceive", "path=UIA/OCR->local text question reasoning");
          const localAnswer = await localPlanner().answerText(extractedScreenText).catch((error) => {
            logCrewAgent("Plan", `local question reasoning unavailable: ${error instanceof Error ? error.message : error}`);
            return null;
          });
          if (localAnswer) grounded = { ...grounded, answer: localAnswer, status: "chat", action: "none", reasoning: "Question text extracted through UIA/OCR and solved by the local text model" };
        }
        else if (intentResult.intent === "describe") {
          logCrewAgent("Perceive", "path=localVLM->configuredCloud describe fallback");
          grounded =
            (await localVlm().query({
              transcript: trimmed,
              screenshots,
              cursorOnScreens,
              conversationHistory: historyForModel.filter((h) => !isBrokenVisionAnswer(h.content)),
              entityMemory: this.entityMemory,
              intent: "describe",
              uiaCatalog,
              uiaCount: uia.elements.length,
            }).catch((error) => {
              logCrewAgent("Perceive", `local VLM unavailable: ${error instanceof Error ? error.message : error}`);
              return null;
            })) ||
            (ai ? await ai.describeScreen(screenshots, uiaCatalog) : grounded);
          if (
            !grounded.answer ||
            isBrokenVisionAnswer(grounded.answer) ||
            grounded.answer.length < 24
          ) {
            const names = [
              ...new Set(
                uia.elements
                  .filter((e) => e.type === "Window" || e.name.length > 2)
                  .map((e) => e.name)
                  .filter((n) => n && !/^neo/i.test(n) && !n.startsWith("("))
              ),
            ].slice(0, 14);
            grounded = {
              ...grounded,
              status: "describe",
              answer:
                names.length > 0
                  ? `On your screen I can see: ${names.join(", ")}.`
                  : grounded.answer ||
                    "I can see your desktop, but few labeled controls were exposed.",
            };
          }
        } else {
          // (B) Constrained LLM: pick element_id from catalog only (no free coords)
          logCrewAgent(
            "Perceive",
            `path=constrainedLLM+catalog intent=${intentResult.intent}`
          );
          const visionParams = {
            transcript: trimmed,
            screenshots,
            cursorOnScreens,
            conversationHistory: historyForModel.filter(
              (h) => !isBrokenVisionAnswer(h.content)
            ),
            entityMemory: this.entityMemory,
            intent:
              intentResult.intent === "task" || intentResult.intent === "chat"
                ? intentResult.intent === "chat"
                  ? "chat" as const
                  : "click" as const
                : intentResult.intent,
            uiaCatalog,
            uiaCount: uia.elements.length,
          };
          const cloudVisionParams = { ...visionParams, conversationHistory: externalConversationHistory(visionParams.conversationHistory, cfg().privacy.externalHistory) };
          grounded =
            (await localVlm().query(visionParams).catch((error) => {
              logCrewAgent("Perceive", `local VLM unavailable: ${error instanceof Error ? error.message : error}`);
              return null;
            })) ||
            (ai ? await ai.query(cloudVisionParams) : grounded);

          if (grounded.elementId != null && uia.elements[grounded.elementId]) {
            uiaHit = uia.elements[grounded.elementId];
            logCrewAgent(
              "Perceive",
              `LLM picked catalog id=${grounded.elementId} "${uiaHit.name}"`
            );
          } else {
            const local = matchUiaElement(trimmed, uia.elements);
            if (local && local.score >= uiaCfg.acceptMatchScore) {
              uiaHit = local.element;
              uiaHitScore = local.score;
              logCrewAgent(
                "Perceive",
                `catalog fallback score=${local.score} "${local.element.name}"`
              );
            }
          }

          // Re-bind VL label → real UIA element (anti-hallucination)
          if (!uiaHit && grounded.targets[0]?.label) {
            const byLabel = matchUiaElement(
              grounded.targets[0].label,
              uia.elements
            );
            if (byLabel && byLabel.score >= uiaCfg.acceptMatchScore) {
              uiaHit = byLabel.element;
              uiaHitScore = byLabel.score;
              logCrewAgent(
                "Perceive",
                `label→UIA rebind score=${byLabel.score} "${uiaHit.name}"`
              );
            }
          }
        }
      }

      // Restore Neo UI ASAP so user can read the answer
      restoreWindows(hidden);

      logCrewAgent(
        "Perceive",
        `status=${grounded!.status} action=${grounded!.action} targets=${grounded!.targets.length} uiaHit=${uiaHit ? uiaHit.name : "none"}`
      );
      logCrewAgent("Perceive", `reasoning: ${grounded!.reasoning}`);
      logCrewAgent(
        "Perceive",
        `answer: ${(grounded!.answer || "").slice(0, 160)}`
      );

      let answer =
        (grounded!.answer || stripPointTags(grounded!.rawText) || "").trim();

      if (!answer || isBrokenVisionAnswer(answer)) {
        if (intentResult.intent === "describe") {
          try {
            const retry = ai ? await ai.describeScreen(screenshots, uiaCatalog) : null;
            if (!retry) throw new Error("No configured vision fallback");
            answer = retry.answer;
            grounded = retry;
          } catch {
            answer =
              "I took a screenshot but couldn't describe it clearly. Try again with your main window fully visible.";
          }
        } else if (intentResult.intent === "click" && /\bclose\b/i.test(trimmed)) {
          answer = "";
        } else {
          answer = defaultAnswer(grounded!.status);
        }
      }

      type PointTag = {
        x: number;
        y: number;
        label: string;
        screen: number;
        action?: "point" | "click";
        click?: boolean;
        /** Already absolute desktop DIP (from UIA) — skip displayLocalToAbsolute. */
        absoluteDip?: boolean;
      };
      let pointTags: PointTag[] = [];

      const agentDryRun = cfg().react.dryRun;
      if (uiaHit) updateVerificationState({ targetSignature: `${uiaHit.source}:${uiaHit.automationId || uiaHit.name}:${uiaHit.type}`, targetScore: uiaHitScore, plannedPostcondition: intentResult.intent === "click" ? "observable UI state must change" : "resolved target remains identifiable" });
      const shouldClick =
        !agentDryRun &&
        this.settings.get("autoClickEnabled") &&
        (intentResult.wantsClick || grounded!.action === "click");

      // Fast path: catalog hit (UIA/OCR)
      if (
        uiaHit &&
        (intentResult.intent === "click" || intentResult.intent === "find")
      ) {
        pointTags = [
          {
            x: uiaHit.cx,
            y: uiaHit.cy,
            label: uiaHit.name || uiaHit.type,
            screen: 0,
            action: shouldClick ? "click" : "point",
            click: shouldClick,
            absoluteDip: true,
          },
        ];
        logCrewAgent(
          "Act",
          `catalog target "${uiaHit.name}" src=${uiaHit.source} DIP(${uiaHit.cx},${uiaHit.cy})`
        );
      }

      // --- Agent 3: ActAgent ---
      // Prefer UIA/OCR catalog hits. Free VL only if uiaOnlyActions is false.
      if (pointTags.length > 0 && uiaHit) {
        this.broadcastThinking(false);
        this.broadcastStage("acting", stageLabel("act", intentResult.intent));
        this.sendLabelOnlyToOverlay(pointTags);

        // Explain *what* and *why* before/after acting (teaching mode, like original Neo)
        const why = explainClickWhy(trimmed, uiaHit, intentResult.intent);
        if (!answer || isBrokenVisionAnswer(answer) || answer.length < 12) {
          answer = why;
        } else if (!answer.toLowerCase().includes((uiaHit.name || "").toLowerCase().slice(0, 12))) {
          answer = `${why} ${answer}`.trim();
        }

        if (agentDryRun) {
          logCrewAgent("Act", "dry-run: highlighted resolved target without sending input");
          answer += " (dry-run: target highlighted; no input sent)";
        } else if (shouldClick && uiaHit.source === "uia") {
          try {
            await flyPointerTo(uiaHit.cx, uiaHit.cy, {
              label: uiaHit.name,
              click: false,
            });
          } catch {
            /* non-fatal */
          }
          const inv = await invokeUiaElement(uiaHit);
          if (inv.ok) {
            logCrewAgent("Act", `UIA ${inv.method} on "${uiaHit.name}" — ${why}`);
            answer += ` (activated via ${inv.method})`;
          } else {
            logCrewAgent("Act", `UIA invoke failed, mouse click fallback`);
            try {
              await clickAt(uiaHit.cx, uiaHit.cy, uiaHit.name);
              answer += " (clicked with mouse)";
            } catch (err) {
              answer += " I found the control but couldn't activate it.";
              logCrewAgent(
                "Act",
                `mouse fallback failed: ${err instanceof Error ? err.message : err}`
              );
            }
          }
        } else {
          try {
            await flyPointerTo(uiaHit.cx, uiaHit.cy, {
              label: uiaHit.name,
              click: shouldClick,
            });
            logCrewAgent(
              "Act",
              `Neo pointer DIP(${uiaHit.cx},${uiaHit.cy}) click=${shouldClick} — ${why}`
            );
            if (shouldClick) answer += " (clicked)";
            else answer += " (pointing here)";
          } catch (err) {
            logCrewAgent(
              "Act",
              `native mouse failed: ${err instanceof Error ? err.message : err}`
            );
            answer += " I found it but couldn't move the Windows cursor.";
          }
        }
      } else if (
        ai &&
        !vision.uiaOnlyActions &&
        (intentResult.intent === "click" || intentResult.intent === "find") &&
        grounded.targets.some((t) => t.confidence >= vision.minPointConfidence)
      ) {
        // Opt-in legacy VL refine path (disabled by default — hallucinates coords)
        logCrewAgent("Act", "legacy VL refine path (NEO_UIA_ONLY_ACTIONS=false)");
        this.broadcastStage("refining", stageLabel("refine", intentResult.intent));
        const seeded = grounded.targets.map((t) => {
          const shot = screenshots[t.screen] || screenshots[0];
          if (!shot) return t;
          const fixed = applyImageSpaceHeuristics(
            {
              x: t.x,
              y: t.y,
              label: t.label,
              screen: t.screen,
              confidence: t.confidence,
            },
            shot.imageDimensions.width,
            shot.imageDimensions.height,
            trimmed
          );
          return { ...t, x: fixed.x, y: fixed.y };
        });
        const refined = await this.refineAndVerifyTargets(
          ai,
          seeded,
          screenshots,
          trimmed,
          { verify: shouldClick }
        );
        const sourcePoints =
          refined.length > 0
            ? refined
            : seeded
                .filter((t) => t.confidence >= vision.minPointConfidence)
                .map((t) => ({
                  x: t.x,
                  y: t.y,
                  label: t.label,
                  screen: t.screen,
                }));
        for (const tag of sourcePoints) {
          const shot = screenshots[tag.screen] || screenshots[0];
          if (!shot) continue;
          const scaleX = shot.bounds.width / shot.imageDimensions.width;
          const scaleY = shot.bounds.height / shot.imageDimensions.height;
          const display = applyDisplaySpaceHeuristics(
            {
              x: Math.round(tag.x * scaleX),
              y: Math.round(tag.y * scaleY),
              label: tag.label,
              screen: tag.screen,
            },
            shot.bounds.width,
            shot.bounds.height,
            trimmed
          );
          const absDip = displayLocalToAbsolute(
            display.screen,
            display.x,
            display.y
          );
          try {
            await flyPointerTo(absDip.x, absDip.y, {
              label: display.label || tag.label,
              click: shouldClick,
            });
          } catch {
            /* ignore */
          }
        }
        this.broadcastThinking(false);
      } else if (shouldClick && /\bclose\b/i.test(trimmed)) {
        this.broadcastStage("acting", "Closing the window…");
        try {
          await closeActiveWindow();
          answer = "Closing the active window with Alt+F4.";
          logCrewAgent("Act", "closeActiveWindow Alt+F4");
        } catch (err) {
          answer =
            "I couldn't close a window automatically. Focus the app you want closed and try again.";
          logCrewAgent(
            "Act",
            `Alt+F4 failed: ${err instanceof Error ? err.message : err}`
          );
        }
        this.broadcastThinking(false);
      } else {
        // No trusted UIA target — do NOT invent a click (anti-hallucination)
        if (
          (intentResult.intent === "click" || intentResult.intent === "find") &&
          !uiaHit
        ) {
          logCrewAgent(
            "Act",
            "abstain: no UIA/OCR match — refusing free VL coords"
          );
          if (
            !answer ||
            isBrokenVisionAnswer(answer) ||
            grounded.status === "found"
          ) {
            answer =
              intentResult.intent === "click"
                ? "I couldn't find a reliable control to click. Name a unique label (e.g. the exact button text)."
                : "I couldn't locate that control reliably. Try a more specific name.";
          }
        }
        this.broadcastThinking(false);
      }

      if (!answer || isBrokenVisionAnswer(answer)) {
        answer =
          intentResult.intent === "describe"
            ? "I captured your screen but need another look — try once more."
            : defaultAnswer(grounded.status);
      }

      // Persist only trustworthy turns; broken vision templates never enter durable memory.
      if (!isBrokenVisionAnswer(answer)) await this.rememberTurn(trimmed, answer);
      else this.conversationHistory.push({ role: "user", content: trimmed });

      // --- Agent 4: SpeakAgent (non-blocking — returns text immediately) ---
      const spoken = await this.finishWithSpeech(answer);
      keepSpeakingVisual = spoken.speaking;
      return spoken.answer;
    } finally {
      restoreWindows(hidden);
      // Don't clobber speaking animation — TTS callback broadcasts done.
      if (!keepSpeakingVisual) {
        this.broadcastThinking(false);
        this.broadcastStage("done", "");
      }
    }
  }

  /**
   * Speak answer asynchronously; return text to chat immediately.
   * Returns whether TTS is running so the finally-block doesn't clobber "speaking".
   */
  private async finishWithSpeech(
    answer: string
  ): Promise<{ answer: string; speaking: boolean }> {
    const ttsOn = this.settings.get("ttsEnabled");
    if (ttsOn && answer) {
      this.broadcastStage("speaking", stageLabel("speak"));
      logCrewAgent("Speak", `provider=${this.settings.get("ttsProvider")} (async)`);
      const speakText = cleanSpeechText(answer, 280);
      void (async () => {
        try {
          // createTTSProvider already chains Cartesia → Kokoro → SAPI → PowerShell
          const tts = createTTSProvider(this.settings);
          await tts.speak(speakText);
          logCrewAgent("Speak", `finished (${this.settings.get("ttsProvider")})`);
        } catch (err: unknown) {
          // Absolute last resort if the chain itself threw
          try {
            const { LocalTTS } = await import("../services/tts/local");
            await new LocalTTS({ rate: 2 }).speak(speakText);
          } catch {
            logCrewAgent(
              "Speak",
              `TTS failed: ${err instanceof Error ? err.message : err}`
            );
            this.broadcastStage(
              "error",
              "Voice playback failed; the text response is still available"
            );
          }
        } finally {
          this.broadcastStage("done", "");
        }
      })();
      return { answer, speaking: true };
    }
    return { answer, speaking: false };
  }

  private async refineAndVerifyTargets(
    ai: NvidiaNimService,
    targets: GroundedTarget[],
    screenshots: ScreenshotResult[],
    userQuery: string,
    opts: { verify: boolean }
  ): Promise<Array<{ x: number; y: number; label: string; screen: number }>> {
    const v = cfg().vision;
    const eligible = targets
      .filter((t) => t.confidence >= v.minPointConfidence)
      .slice(0, 2); // cap work for speed

    const results = await Promise.all(
      eligible.map(async (tag) => {
        const shot = screenshots[tag.screen];
        if (!shot) return null;

        const imgW = shot.imageDimensions.width;
        const imgH = shot.imageDimensions.height;
        let x = clamp(Math.round(tag.x), 0, imgW - 1);
        let y = clamp(Math.round(tag.y), 0, imgH - 1);
        let refinedOk = false;

        for (const cropSize of v.refineCropSizes) {
          try {
            const crop = cropScreenshotRegion(shot, x, y, cropSize);
            const refined = await ai.refinePoint(
              crop.data,
              crop.claudeSize.w,
              crop.claudeSize.h,
              tag.label,
              userQuery
            );
            if (!refined) continue;
            const imgX = crop.origin.x + refined.x / crop.pxPerImageDim;
            const imgY = crop.origin.y + refined.y / crop.pxPerImageDim;
            x = clamp(Math.round(imgX), 0, imgW - 1);
            y = clamp(Math.round(imgY), 0, imgH - 1);
            refinedOk = true;
            break;
          } catch {
            /* try next crop size */
          }
        }

        if (!refinedOk && tag.confidence < v.minUnrefinedConfidence) {
          return null;
        }

        // Verify at most once, and only when refine did not already lock the point
        if (opts.verify && !refinedOk) {
          try {
            const verifyCrop = cropScreenshotRegion(shot, x, y, 220);
            const verdict = await ai.verifyTarget(
              verifyCrop.data,
              verifyCrop.claudeSize.w,
              verifyCrop.claudeSize.h,
              tag.label,
              userQuery
            );
            if (!verdict.match && tag.confidence < 0.7) {
              return null;
            }
          } catch {
            // Network/verify errors: keep refined or high-confidence pass-1
            if (!refinedOk && tag.confidence < v.minUnrefinedConfidence) {
              return null;
            }
          }
        }

        return { x, y, label: tag.label, screen: tag.screen };
      })
    );

    return results.filter(
      (r): r is { x: number; y: number; label: string; screen: number } =>
        r !== null
    );
  }

  /**
   * Show Neo-style triangle + label on the overlay (native cursor flies separately).
   */
  private sendLabelOnlyToOverlay(
    pointTags: Array<{
      x: number;
      y: number;
      label: string;
      screen: number;
      action?: "point" | "click";
      click?: boolean;
      absoluteDip?: boolean;
    }>
  ): void {
    const byScreen = new Map<number, typeof pointTags>();
    for (const tag of pointTags) {
      const list = byScreen.get(tag.screen) || [];
      list.push(tag);
      byScreen.set(tag.screen, list);
    }
    for (const [screenIdx, tags] of byScreen) {
      const win = this.overlayWindows[screenIdx] || this.overlayWindows[0];
      if (win && !win.isDestroyed()) {
        win.webContents.send(
          "overlay:point",
          tags.map((t) => ({
            ...t,
            // Label only — never a second triangle (companion buddy is the only Neo mark)
            showTriangle: false,
          }))
        );
      }
    }
  }

  private pushEntities(
    refined: Array<{ x: number; y: number; label: string; screen: number }>,
    query: string
  ): void {
    for (const t of refined) {
      this.entityMemory.push({
        id: `t${this.turnCounter}-${t.screen}-${t.x}-${t.y}`,
        label: t.label,
        screen: t.screen,
        x: t.x,
        y: t.y,
        query,
      });
    }
    const maxEnt = cfg().history.maxEntityMemory;
    if (this.entityMemory.length > maxEnt) {
      this.entityMemory = this.entityMemory.slice(-maxEnt);
    }
  }

  clearHistory(): void {
    this.conversationHistory = [];
    this.entityMemory = [];
    this.turnCounter = 0;
  }

  listConversations(): Promise<MemorySession[]> { return this.durableMemory.listSessions(); }

  listAgencyAgents(): AgencyAgentSummary[] {
    return getAgencyManager().list();
  }
  getActiveAgencyAgent(): AgencyAgentSummary | null {
    const a = getAgencyManager().getActive();
    if (!a) return null;
    return {
      id: a.id,
      name: a.name,
      division: a.division,
      mode: a.mode,
      source: a.source,
      specialty: a.specialty,
      active: true,
    };
  }
  activateAgencyAgent(query: string): { ok: boolean; message: string } {
    const mgr = getAgencyManager();
    const result = mgr.activate(query);
    if (!result.ok || !result.agent) {
      return { ok: false, message: result.error || "No match" };
    }
    return { ok: true, message: mgr.formatActivate(result.agent) };
  }
  deactivateAgencyAgent(): void {
    getAgencyManager().deactivate();
  }

  getVerificationSessionId(): string | null { return this.durableMemory.getSessionId(); }
  cancelActiveTask(): void { this.activeRequestGeneration += 1; updateVerificationState({ stage: "cancelled", verificationResult: "cancel requested", activeTool: "" }); }

  async newConversation(title?: string): Promise<{ sessionId: string | null; messages: MemoryMessage[] }> {
    const messages = await this.durableMemory.createSession(title);
    this.conversationHistory = [];
    this.entityMemory = [];
    this.turnCounter = 0;
    return { sessionId: this.durableMemory.getSessionId(), messages };
  }

  async resumeConversation(sessionId: string): Promise<{ sessionId: string | null; messages: MemoryMessage[] }> {
    const messages = await this.durableMemory.resumeSession(sessionId);
    this.conversationHistory = messages.slice(-cfg().history.maxConversationTurns * 2);
    this.entityMemory = [];
    this.turnCounter = Math.floor(messages.length / 2);
    return { sessionId: this.durableMemory.getSessionId(), messages };
  }

  renameConversation(sessionId: string, title: string): Promise<void> { return this.durableMemory.renameSession(sessionId, title); }

  async deleteConversation(sessionId: string): Promise<{ sessionId: string | null; messages: MemoryMessage[] }> {
    const wasActive = this.durableMemory.getSessionId() === sessionId;
    const messages = await this.durableMemory.deleteSession(sessionId);
    if (wasActive) {
      this.conversationHistory = messages.slice(-cfg().history.maxConversationTurns * 2);
      this.entityMemory = [];
      this.turnCounter = Math.floor(messages.length / 2);
    }
    return { sessionId: this.durableMemory.getSessionId(), messages };
  }

  exportConversation(sessionId: string) { return this.durableMemory.exportSession(sessionId); }

  async setMemoryMode(memoryEnabled: boolean, privateSession: boolean): Promise<void> {
    this.settings.set("memoryEnabled", memoryEnabled);
    this.settings.set("privateSession", privateSession);
    this.durableMemory.setEnabled(memoryEnabled);
    this.durableMemory.setPrivate(privateSession);
    this.conversationHistory = [];
    this.entityMemory = [];
    this.turnCounter = 0;
    if (memoryEnabled && !privateSession) this.conversationHistory = await this.durableMemory.load();
  }

  async clearAllConversations(): Promise<{ sessionId: string | null; messages: MemoryMessage[] }> {
    await this.durableMemory.clearAll();
    this.conversationHistory = [];
    this.entityMemory = [];
    this.turnCounter = 0;
    const messages = this.settings.get("memoryEnabled") && !this.settings.get("privateSession") ? await this.durableMemory.load() : [];
    return { sessionId: this.durableMemory.getSessionId(), messages };
  }

  /**
   * Explain a screen region the user circled (configured hold-key + brush trail).
   * Uses UIA elements inside the box + a vision crop for understanding.
   */
  async explainRegion(opts: {
    x: number;
    y: number;
    width: number;
    height: number;
    path?: Array<{ x: number; y: number }>;
  }): Promise<string> {
    if (!this.canUseCloud() && !localVlm().status().available) {
        throw new Error(
          "Local vision is not installed. Configure NEO_LLAMA_SERVER and NEO_VLM_MODEL, or explicitly configure a cloud vision provider."
        );
      }

    this.broadcastStage("querying", "Reading circled area…");
    const uia = await scanUiAutomation({ maxElements: cfg().uia.maxElements });
    const inBox = uia.elements.filter((e) =>
      elementIntersectsBox(e, opts.x, opts.y, opts.width, opts.height)
    );
    const catalog = formatUiaForPrompt(inBox.length ? inBox : uia.elements, 40);
    let regionText = inBox.map(element => element.name).filter(Boolean).join("\n");
    if (!looksLikeQuestionText(regionText)) {
      try {
        const ocr = await scanScreenOcr({ maxBoxes: 100 });
        const text = ocr.boxes.filter(box => box.cx >= opts.x && box.cy >= opts.y && box.cx <= opts.x + opts.width && box.cy <= opts.y + opts.height).map(box => box.text).join("\n");
        if (text.length > regionText.length) regionText = text;
      } catch (error) {
        logCrewAgent("Perceive", `region OCR unavailable: ${error instanceof Error ? error.message : error}`);
      }
    }

    const hidden: BrowserWindow[] = [];
    try {
      hideNeoWindows(hidden);
      await sleep(40);
      const shots = await this.screenCapture.captureAllScreens();
      restoreWindows(hidden);

      // Prefer shot that contains the box center
      const cx = opts.x + opts.width / 2;
      const cy = opts.y + opts.height / 2;
      const shot =
        shots.find(
          (s) =>
            cx >= s.bounds.x &&
            cy >= s.bounds.y &&
            cx < s.bounds.x + s.bounds.width &&
            cy < s.bounds.y + s.bounds.height
        ) || shots[0];
      if (!shot) throw new Error("Could not capture screen for region.");

      const crop = cropDisplayRect(shot, {
        x: opts.x,
        y: opts.y,
        width: opts.width,
        height: opts.height,
      });

      this.broadcastStage("querying", "Understanding selection…");
      const ai = this.canUseCloud() ? this.getAI() : null;
      let answer = "";
      if (looksLikeQuestionText(regionText) && localPlanner().status().available) {
        this.broadcastStage("querying", "Solving visible question locally…");
        answer = await localPlanner().answerText(regionText).catch((error) => {
          logCrewAgent("Plan", `local question reasoning unavailable: ${error instanceof Error ? error.message : error}`);
          return null;
        }) || "";
      }

      const localShot = crop
        ? { ...shot, data: crop.data, imageDimensions: { width: crop.w, height: crop.h }, bounds: { x: 0, y: 0, width: crop.w, height: crop.h }, _source: undefined }
        : shot;
      updateVerificationState({ vlmUsed: true });
      const localAnswer = answer ? null : await localVlm().query({
        transcript: "Explain the selected screen region.",
        screenshots: [localShot],
        cursorOnScreens: [],
        conversationHistory: [],
        entityMemory: [],
        intent: "chat",
        uiaCatalog: catalog,
        uiaCount: inBox.length,
      }).catch((error) => {
        logCrewAgent("Perceive", `local VLM region fallback unavailable: ${error instanceof Error ? error.message : error}`);
        return null;
      });
      answer = localAnswer?.answer || "";

      if (!answer && ai && crop) {
        answer = await ai.describeCrop(
          crop.data,
          crop.w,
          crop.h,
          catalog,
          inBox.map((e) => e.name).filter(Boolean).slice(0, 12)
        );
      } else if (!answer && ai) {
        const grounded = await ai.describeScreen([shot], catalog);
        answer = grounded.answer;
      }

      if (!answer || isBrokenVisionAnswer(answer)) {
        if (inBox.length) {
          answer = `In that area I can see: ${inBox
            .map((e) => e.name || e.type)
            .filter(Boolean)
            .slice(0, 8)
            .join(", ")}.`;
        } else {
          answer =
            "I captured the area you circled but couldn't identify a clear control. Try a tighter circle.";
        }
      }

      // Never fly a second Neo mark into the circle center — that is the
      // duplicate-cursor bug (buddy already sits on the OS cursor; brush marks the region).
      clearOverlayPointer();

      await this.rememberTurn(`[circled region ${Math.round(opts.width)}×${Math.round(opts.height)}]`, answer);

      const spoken = await this.finishWithSpeech(answer);
      return spoken.answer;
    } finally {
      restoreWindows(hidden);
      this.broadcastStage("done", "");
    }
  }
}

function looksLikeQuestionText(text: string): boolean {
  const normalized = text.toLowerCase();
  return text.trim().length >= 30 && (normalized.includes("?") || /\b(question|which|what|where|when|who|how)\b/.test(normalized));
}

function elementIntersectsBox(
  e: UiaElement,
  bx: number,
  by: number,
  bw: number,
  bh: number
): boolean {
  const ex0 = e.x;
  const ey0 = e.y;
  const ex1 = e.x + e.width;
  const ey1 = e.y + e.height;
  const bx1 = bx + bw;
  const by1 = by + bh;
  return ex0 < bx1 && ex1 > bx && ey0 < by1 && ey1 > by;
}

function intentLabel(intent: AgentIntent): string {
  switch (intent) {
    case "describe":
      return "Scanning what's on screen…";
    case "task":
      return "Planning multi-step task…";
    case "click":
      return "Finding what to click…";
    case "find":
      return "Looking for that control…";
    default:
      return "Thinking…";
  }
}

function defaultAnswer(
  status: string
): string {
  if (status === "not_found") return "I couldn't find that on your screen right now.";
  if (status === "ambiguous")
    return "A few things could match — can you be more specific?";
  if (status === "describe") return "I can see your screen, but the description came back empty.";
  return "I looked at your screen but couldn't form a clear answer.";
}

function hideNeoWindows(bucket: BrowserWindow[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || !win.isVisible()) continue;
    // Keep overlays + companion cursor; hide chat / settings only.
    const url = win.webContents.getURL();
    if (url.includes("overlay") || url.includes("companion-cursor")) continue;
    try {
      win.hide();
      bucket.push(win);
    } catch {
      /* ignore */
    }
  }
}

function restoreWindows(bucket: BrowserWindow[]): void {
  while (bucket.length) {
    const win = bucket.pop();
    if (win && !win.isDestroyed()) {
      try {
        win.showInactive();
      } catch {
        /* ignore */
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/** Human teaching line: what control + why it matches the ask. */
function explainClickWhy(
  query: string,
  el: UiaElement,
  intent: AgentIntent
): string {
  const name = (el.name || el.type || "control").trim();
  const type = el.type || "control";
  if (intent === "find") {
    return `“${name}” is here — it's a ${type} that matches “${query}”.`;
  }
  if (/\bclose\b/i.test(query)) {
    return `Closing via “${name}” (${type}), which is the close control for your request.`;
  }
  if (intent === "click") {
    return `Clicking “${name}” (${type}) because it best matches “${query}”.`;
  }
  return `Focusing “${name}” (${type}) for “${query}”.`;
}

function stepWhy(op: string, label: string, detail: string): string {
  if (op === "open") {
    if (/\{q\}|search\?|results\?/i.test(detail + label) || /https?:\/\//i.test(detail)) {
      return "opened the target URL / search page";
    }
    return "launch so the app is in front";
  }
  if (op === "type") return "entered text into the focused field";
  if (op === "hotkey") return "keyboard shortcut to focus a field";
  if (op === "click") return "activate the matching on-screen control";
  if (op === "find") return "point at the matching control";
  return detail && detail.length < 80 ? detail : "";
}
export function extractUserFact(text: string): { name: string; type: string; value: string } | null {
  const match = text.trim().match(/^(?:actually[, ]+|remember that\s+)?my\s+([a-z][a-z0-9 _-]{0,60}?)\s+is\s+(.{1,500})$/i);
  if (!match) return null;
  const name = match[1].trim().toLowerCase();
  const value = match[2].trim().replace(/[.!?]+$/, "");
  if (!name || !value || /(?:api[\s_-]?key|token|password|secret)/i.test(name)) return null;
  return { name, type: "user_fact", value };
}

export function buildDeterministicSummary(history: ConversationEntry[]): string {
  const important = history.filter(entry => entry.role === "user" && /\b(?:remember|prefer|must|should|do not|don't|actually|my\s+.+\s+is)\b/i.test(entry.content)).slice(-12);
  if (!important.length) return "";
  return `User commitments and corrections:\n${important.map(entry => `- ${String(redactForLog(entry.content)).slice(0, 500)}`).join("\n")}`.slice(0, 8_000);
 }
export function externalConversationHistory<T>(history: T[], enabled: boolean): T[] {
  return enabled ? [...history] : [];
}