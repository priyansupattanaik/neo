/**
 * Generic multi-step task planner.
 *
 * Turns natural language into ordered atomic steps (open / navigate / type /
 * click / find). No site- or browser-specific branches in this file —
 * apps/sites come only from the catalog (env / NEO_CATALOG_JSON).
 *
 * ponytail: pure regex heuristics, no LLM — ceiling is long/ambiguous utterances
 * and locale phrasing. Upgrade path: optional LLM plan when isMultiStepCommand
 * but planTaskHeuristic returns empty/weak steps (ReAct planNext already covers stuck).
 */

import {
  buildSiteSearchUrl,
  cleanWebName,
  defaultBrowser,
  findSiteInText,
  resolveApp,
  resolveSite,
  resolveWebsiteUrl,
  webSearchUrl,
  SiteEntry,
  AppEntry,
} from "./catalog";
import * as fs from "fs";
import * as path from "path";

export type StepOp =
  | "open"
  | "click"
  | "type"
  | "hotkey"
  | "wait_for"
  | "find";

export interface PlanStep {
  id: number;
  op: StepOp;
  label: string;
  target?: string;
  arg?: string;
  submit?: boolean;
  waitKind?: "window" | "control" | "results";
  processName?: string;
  titleHints?: string[];
}

export interface TaskPlan {
  multi: boolean;
  useExecutor: boolean;
  steps: PlanStep[];
  reason: string;
  clarification?: string;
  resumeCommand?: string;
}

const SCREEN_REASONING =
  /\b(answer|solve|explain|work\s*out|read)\b[\s\S]{0,100}\b(question|quiz|problem|test|equation|puzzle)\b|\b(question|quiz|problem)\s*(?:number|no\.?|#)?\s*\d+\b/i;

const DIRECT_DESKTOP_ACTION =
  /\b(click|press|tap|open|launch|start|type|close|submit|check)\b/i;

/** Screen understanding is perception/reasoning, never an implicit click plan. */
export function isScreenReasoningRequest(text: string): boolean {
  const t = (text || "").trim();
  return !!t && SCREEN_REASONING.test(t) && !DIRECT_DESKTOP_ACTION.test(t);
}

/** Action verbs that can chain into multi-step tasks. */
const VERB =
  /\b(open|launch|start|go to|goto|navigate(?:\s+to)?|move(?:\s+to)?|visit|browse|search(?:\s+for)?|look up|type|write|enter|click|press|tap|select|play|close|find|show|focus)\b/i;

/**
 * True when the utterance looks like a compound workflow (any domain).
 */
export function isMultiStepCommand(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (
    /\b(then|after that|and then|next|afterwards|followed by|first\b.+\bthen\b|step\s*\d)\b/i.test(
      t
    )
  ) {
    return true;
  }
  if (/\b(do (?:both|all|these|the following)|multiple things|one after (?:the )?other)\b/i.test(t)) {
    return true;
  }
  const verbs = t.match(new RegExp(VERB.source, "gi"));
  if (verbs && verbs.length >= 2) return true;
  // open X and Y / open X and type …
  if (
    /\b(open|launch|start)\b/i.test(t) &&
    /\band\b/i.test(t) &&
    VERB.test(t.replace(/\b(open|launch|start)\b/i, " "))
  ) {
    return true;
  }
  // "type hello and press enter" / "click save and close"
  if (verbs && verbs.length >= 1 && /\band\b/i.test(t) && VERB.test(t.split(/\band\b/i).slice(1).join(" and "))) {
    return true;
  }
  if ((t.match(/,/g) || []).length >= 1 && verbs && verbs.length >= 2) return true;
  return false;
}

/**
 * Free heuristic planner — domain-agnostic action sequence.
 */
export function planTaskHeuristic(transcript: string): TaskPlan {
  const raw = transcript.trim();

  // A comma in natural prose is not a desktop workflow. Screen questions and
  // other non-action requests must stay on the screenshot reasoning path.
  if (isScreenReasoningRequest(raw) || !VERB.test(raw)) {
    return {
      multi: false,
      useExecutor: false,
      steps: [],
      reason: isScreenReasoningRequest(raw)
        ? "screen reasoning (no implicit action)"
        : "no desktop action verb",
    };
  }
  if (!raw) {
    return {
      multi: false,
      useExecutor: false,
      steps: [],
      reason: "empty",
    };
  }

  // Drive/folder voice phrasing (e.g. "open volume D … folder called Migration")
  // — prefer direct Explorer paths over vague open/click clauses.
  const fsPlan = planExplorerFilesystem(raw);
  if (fsPlan) return fsPlan;

  // "open and search X" / "open search for X" (app omitted — use default browser)
  const openSearchPlan = planOpenAndSearch(raw);
  if (openSearchPlan) return openSearchPlan;

  // "open Cartesia website" / "open github.com" / "go to openai"
  const websitePlan = planOpenWebsite(raw);
  if (websitePlan) return websitePlan;

  const clauses = splitIntoClauses(raw);
  const steps: PlanStep[] = [];
  let id = 1;
  let lastApp: AppEntry | null = null;
  let lastSite: SiteEntry | null = null;

  // Single-clause open → still use executor
  if (clauses.length === 1 && !isMultiStepCommand(raw)) {
    if (/^\s*(open|launch|start)\b/i.test(raw)) {
      return planOpenAnything(raw);
    }
    return {
      multi: false,
      useExecutor: false,
      steps: [
        {
          id: 1,
          op: inferSingleOp(raw.toLowerCase()),
          label: raw,
          target: raw,
          arg: raw,
        },
      ],
      reason: "single-step vision/UIA path",
    };
  }

  for (const clause of clauses) {
    const built = clauseToSteps(clause, {
      lastApp,
      lastSite,
      fullUtterance: raw,
    });
    for (const s of built.steps) {
      steps.push({ ...s, id: id++ });
    }
    if (built.app) lastApp = built.app;
    if (built.site) lastSite = built.site;
  }

  if (steps.length === 0) {
    return {
      multi: false,
      useExecutor: false,
      steps: [
        {
          id: 1,
          op: "click",
          label: raw,
          target: raw,
        },
      ],
      reason: "fallback single click",
    };
  }

  // Insert wait_for window after each open (if not already present)
  let withWaits = interleaveWaits(steps);
  let actionSteps = withWaits.filter((s) => s.op !== "wait_for");

  // Multi utterance but only one action step — force second pass on and-split
  if (isMultiStepCommand(raw) && actionSteps.length < 2) {
    const aggressive = splitIntoClauses(raw);
    if (aggressive.length >= 2) {
      const rebuilt: PlanStep[] = [];
      let rid = 1;
      let a = lastApp;
      let s = lastSite;
      for (const clause of aggressive) {
        const built = clauseToSteps(clause, {
          lastApp: a,
          lastSite: s,
          fullUtterance: raw,
        });
        for (const st of built.steps) rebuilt.push({ ...st, id: rid++ });
        if (built.app) a = built.app;
        if (built.site) s = built.site;
      }
      if (rebuilt.length > steps.length) {
        withWaits = interleaveWaits(rebuilt);
        actionSteps = withWaits.filter((st) => st.op !== "wait_for");
      }
    }
  }

  const multi = actionSteps.length >= 2 || isMultiStepCommand(raw);
  return {
    multi,
    useExecutor: multi || actionSteps.length >= 1 && isMultiStepCommand(raw),
    steps: renumber(withWaits),
    reason:
      actionSteps.length >= 2
        ? "generic multi-step plan"
        : multi
          ? "multi-step markers with thin plan"
          : "generic multi-step plan",
  };
}

// --- clause parsing -------------------------------------------------------

function splitIntoClauses(raw: string): string[] {
  // Prefer explicit sequence markers (include "first … then" leftovers as then-splits)
  let parts = raw
    .replace(/^\s*first\s*,?\s*/i, "")
    .split(
      /\s*(?:,\s*(?:and\s+)?|\s+then\s+|\s+and\s+then\s+|\s+after\s+that\s+|\s+next\s*,?\s+|\s+afterwards\s+|\s+followed\s+by\s+|\s*;\s*)\s*/i
    )
    .map((s) => s.trim())
    .filter(Boolean);

  // Always further-split on " and " when the right side is a new action verb.
  // Primary "then" splits used to leave "Open Notepad and type hello" as one clause,
  // which dropped the type step.
  parts = splitAndVerbClauses(parts);

  // Numbered steps: "1. open notepad 2. type hi"
  if (parts.length === 1 && /\b1[\).:]\s+\S+/i.test(raw) && /\b2[\).:]\s+\S+/i.test(raw)) {
    const numbered = raw
      .split(/\s*(?:\d+[\).:]\s+)/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (numbered.length >= 2) parts = numbered;
  }

  return parts.length ? parts : [raw];
}

/** Split each clause on " and " when the RHS starts with a desktop action verb. */
function splitAndVerbClauses(parts: string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    const andSplit = part.split(/\s+and\s+/i);
    if (andSplit.length < 2) {
      out.push(part);
      continue;
    }
    const rebuilt: string[] = [andSplit[0].trim()];
    for (let i = 1; i < andSplit.length; i++) {
      const piece = andSplit[i].trim();
      const startsWithVerb =
        /^(open|launch|start|go to|goto|navigate|move|visit|browse|search|look up|type|write|enter|click|press|tap|select|play|close|find|show|focus)\b/i.test(
          piece
        );
      const folderContinuation =
        /^(there\s+is|there'?s|a\s+folder|the\s+folder|folder)\b/i.test(piece);
      if (startsWithVerb || folderContinuation || /^(for|to)\s+/i.test(piece)) {
        rebuilt.push(piece);
      } else {
        rebuilt[rebuilt.length - 1] += " and " + piece;
      }
    }
    for (const r of rebuilt) if (r.trim()) out.push(r.trim());
  }
  return out.length ? out : parts;
}

interface ClauseContext {
  lastApp: AppEntry | null;
  lastSite: SiteEntry | null;
  fullUtterance: string;
}

interface ClauseResult {
  steps: PlanStep[];
  app: AppEntry | null;
  site: SiteEntry | null;
}

function clauseToSteps(clause: string, ctx: ClauseContext): ClauseResult {
  const c = clause.trim();
  let app = ctx.lastApp;
  let site = ctx.lastSite;
  const steps: PlanStep[] = [];

  // URL anywhere in clause
  const urlMatch = c.match(/https?:\/\/[^\s,]+/i);
  const url = urlMatch ? urlMatch[0].replace(/[.,;)+]+$/, "") : null;

  // --- MOVE / GO TO path (File Explorer destinations, drive letters) ---
  if (/^\s*(move(?:\s+to)?|go to|goto|navigate(?:\s+to)?)\b/i.test(c)) {
    const dest =
      extractAfterVerb(
        c,
        /move(?:\s+to)?|go to|goto|navigate(?:\s+to)?/i
      ) || c.replace(/^\s*\S+\s+/i, "").trim();
    const pathArg = resolveExplorerPath(dest);
    const explorer = resolveApp("explorer") || resolveApp("file explorer");
    if (pathArg) {
      app = explorer || app;
      steps.push({
        id: 0,
        op: "open",
        label: `Open Explorer → ${dest || pathArg}`,
        target: explorer?.id || "explorer",
        arg: pathArg,
        processName: explorer?.process || "explorer",
        titleHints: [
          ...(explorer?.titleHints || ["file explorer", "explorer"]),
          dest,
        ].filter(Boolean) as string[],
      });
      return { steps, app, site };
    }
    // Unknown destination: click/find by label (UIA) inside focused app
    steps.push({
      id: 0,
      op: "click",
      label: `Go to “${cleanTarget(dest || c)}”`,
      target: cleanTarget(dest || c),
    });
    return { steps, app, site };
  }

  // --- OPEN / LAUNCH / START app or site ---
  if (/^\s*(open|launch|start)\b/i.test(c) || /^\s*(visit|browse)\b/i.test(c)) {
    // Strip verb even when clause is just "Open" (no trailing space/target)
    const rest = c
      .replace(/^\s*(open|launch|start|visit|browse)\b\s*/i, "")
      .trim();

    // open APP and … already split; rest may be "chrome", "spotify", "youtube"
    let head = rest.split(/\s+and\s+|\s+then\s+/i)[0].trim();
    // Never treat the verb residue or stopwords as an app name
    if (isBogusOpenTarget(head)) head = "";

    const resolvedSite =
      (head ? resolveSite(head) || findSiteInText(head) : null) ||
      findSiteInText(c) ||
      findSiteInText(ctx.fullUtterance);
    let resolvedApp =
      (head ? resolveApp(head) : null) ||
      (resolvedSite ? defaultBrowser() : null) ||
      (url ? defaultBrowser() : null);

    // "open" with no app, but sibling clause will search → default browser
    if (!resolvedApp && !head && !url) {
      const full = ctx.fullUtterance || c;
      if (/\b(search|look up|google|bing)\b/i.test(full)) {
        resolvedApp = defaultBrowser();
      }
    }

    if (resolvedApp) app = resolvedApp;
    if (resolvedSite) site = resolvedSite;

    // Paths/drives always open via Explorer (not as fake app names)
    const pathFromHead =
      (head ? resolveExplorerPath(head) : null) ||
      (rest ? resolveExplorerPath(rest) : null);
    const explorer = resolveApp("explorer") || resolveApp("file explorer");
    let openArg =
      url ||
      (resolvedSite?.url) ||
      undefined;
    if (pathFromHead && !openArg) {
      openArg = pathFromHead;
      if (!resolvedApp || resolvedApp.id === "explorer") {
        app = explorer || resolvedApp;
      }
    }

    const targetApp =
      openArg && isFilesystemOpenArg(openArg)
        ? explorer || resolvedApp
        : resolvedApp || (openArg ? explorer : null);

    if (targetApp || openArg) {
      if (targetApp) app = targetApp;
      steps.push({
        id: 0,
        op: "open",
        label: openArg
          ? `Open ${targetApp?.id || "explorer"} → ${openArg}`
          : `Open ${targetApp?.id || "app"}`,
        target: targetApp?.id || (openArg ? "explorer" : "browser"),
        arg: openArg,
        processName: targetApp?.process || (openArg ? "explorer" : undefined),
        titleHints: [
          ...(targetApp?.titleHints || []),
          ...(resolvedSite?.aliases || []),
          head,
        ].filter(Boolean) as string[],
      });
    }

    // Search intent in same clause: "open youtube search cats"
    const searchInOpen = extractSearchFromClause(c, resolvedSite);
    if (searchInOpen && resolvedSite) {
      const su = buildSiteSearchUrl(resolvedSite, searchInOpen);
      if (su && steps[0]?.op === "open") {
        steps[0].arg = su;
        steps[0].label = `Open ${resolvedSite.id} search “${searchInOpen}”`;
      } else {
        steps.push(...searchSteps(searchInOpen, resolvedSite, app));
      }
    } else if (searchInOpen && !resolvedSite) {
      if (!app) app = defaultBrowser();
      if (steps.length === 0 && app) {
        steps.push({
          id: 0,
          op: "open",
          label: `Open ${app.id}`,
          target: app.id,
          processName: app.process,
          titleHints: app.titleHints,
        });
      }
      steps.push(...searchSteps(searchInOpen, null, app));
    }

    return { steps, app, site };
  }

  // --- SEARCH (optional trailing "and click …" in same clause) ---
  if (/^\s*(search(?:\s+for)?|look up|query)\b/i.test(c) || /\bsearch\b/i.test(c)) {
    const siteHere =
      findSiteInText(c) ||
      extractOnSite(c) ||
      ctx.lastSite;
    // Split "search X and click Y" into search + click
    let searchPart = c;
    let clickPart: string | null = null;
    const clickSplit = c.match(
      /^(.*?)(?:\s+and\s+(?:then\s+)?)((?:click|press|select|play|open)\b.*)$/i
    );
    if (clickSplit) {
      searchPart = clickSplit[1].trim();
      clickPart = clickSplit[2].trim();
    }
    const q =
      extractSearchFromClause(searchPart, siteHere) ||
      extractAfterVerb(searchPart, /search(?:\s+for)?|look up|query/i);
    if (q) {
      site = siteHere || site;
      const browser = app || defaultBrowser();
      app = browser;
      const su = site ? buildSiteSearchUrl(site, q) : null;
      if (su) {
        steps.push({
          id: 0,
          op: "open",
          label: `Search “${q}”${site ? ` on ${site.id}` : ""}`,
          target: browser.id,
          arg: su,
          processName: browser.process,
          titleHints: [
            ...browser.titleHints,
            ...(site?.aliases || []),
          ],
        });
      } else {
        steps.push(...searchSteps(q, site, browser));
      }
    }
    if (clickPart) {
      const sub = clauseToSteps(clickPart, {
        lastApp: app,
        lastSite: site,
        fullUtterance: ctx.fullUtterance,
      });
      steps.push(...sub.steps);
      if (sub.app) app = sub.app;
      if (sub.site) site = sub.site;
    }
    return { steps, app, site };
  }

  // --- TYPE / WRITE / ENTER text ---
  if (/^\s*(type|write|enter)\b/i.test(c)) {
    let text =
      extractAfterVerb(c, /type|write|enter/i) || c.replace(/^\s*\w+\s+/i, "");
    // "type hello then press enter" / "type hi and hit enter"
    const wantsSubmit =
      /\b(submit|send)\b/i.test(c) ||
      /\b(press|hit|and)\s+enter\b/i.test(c) ||
      /\benter\s*$/i.test(c);
    text = text
      .replace(/\s+(?:and\s+)?(?:then\s+)?(?:press|hit)\s+enter\b.*$/i, "")
      .replace(/\s+and\s+submit\b.*$/i, "")
      .trim();
    if (text) {
      steps.push({
        id: 0,
        op: "type",
        label: wantsSubmit ? `Type “${text}” + Enter` : `Type “${text}”`,
        arg: text,
        submit: wantsSubmit,
      });
    }
    return { steps, app, site };
  }

  // --- CLOSE window / app ---
  if (/^\s*close\b/i.test(c)) {
    const rest = (extractAfterVerb(c, /close/i) || "").trim();
    // "close" / "close the window" / "close it" → Windows Close control
    const generic =
      !rest ||
      /^(the\s+)?(window|app|application|it|this|that)s?$/i.test(rest);
    const target = generic
      ? "Close"
      : cleanTarget(rest.replace(/^(the\s+)?window\s+(named|called|titled)\s+/i, ""));
    steps.push({
      id: 0,
      op: "click",
      label: generic ? "Close window" : `Close “${target}”`,
      target,
    });
    return { steps, app, site };
  }

  // --- CLICK / PRESS / TAP / SELECT / PLAY ---
  if (/^\s*(click|press|tap|select|play|hit)\b/i.test(c)) {
    const target =
      extractAfterVerb(c, /click|press|tap|select|play|hit/i) || c;
    const clean = cleanTarget(target);
    // "press enter" / "hit enter" is a key, not a UIA name
    if (/^(enter|return|tab|escape|esc)$/i.test(clean || target.trim())) {
      const key = /^(return)$/i.test(clean || "") ? "enter" : (clean || target).toLowerCase();
      steps.push({
        id: 0,
        op: "hotkey",
        label: `Press ${key}`,
        arg: key === "esc" ? "escape" : key,
      });
      return { steps, app, site };
    }
    steps.push({
      id: 0,
      op: "click",
      label: `Click “${clean || target}”`,
      target: clean || target,
    });
    return { steps, app, site };
  }

  // --- FIND / SHOW / FOCUS ---
  if (/^\s*(find|show|locate|focus|highlight)\b/i.test(c)) {
    const target =
      extractAfterVerb(c, /find|show|locate|focus|highlight/i) || c;
    steps.push({
      id: 0,
      op: "find",
      label: `Find “${cleanTarget(target)}”`,
      target: cleanTarget(target),
    });
    return { steps, app, site };
  }

  // --- Bare URL ---
  if (url) {
    const browser = defaultBrowser();
    app = browser;
    steps.push({
      id: 0,
      op: "open",
      label: `Open ${url}`,
      target: browser.id,
      arg: url,
      processName: browser.process,
      titleHints: browser.titleHints,
    });
    return { steps, app, site };
  }

  // --- Unknown clause: treat as click/find target for UIA ---
  steps.push({
    id: 0,
    op: "click",
    label: c,
    target: c,
  });
  return { steps, app, site };
}

/** Generic in-app search: optional hotkey → focus search control → type + enter. */
function searchSteps(
  query: string,
  site: SiteEntry | null,
  app: AppEntry | null
): PlanStep[] {
  const steps: PlanStep[] = [];
  if (site?.searchHotkey) {
    steps.push({
      id: 0,
      op: "hotkey",
      label: `Focus search (${site.searchHotkey})`,
      arg: site.searchHotkey,
    });
  } else {
    const searchName = site?.searchNames?.[0] || "search";
    steps.push({
      id: 0,
      op: "click",
      label: `Focus “${searchName}” field`,
      target: searchName,
    });
  }
  steps.push({
    id: 0,
    op: "wait_for",
    label: "Wait for search field",
    waitKind: "control",
    target: (site?.searchNames || ["search"]).join("|"),
    processName: app?.process,
    titleHints: app?.titleHints,
  });
  steps.push({
    id: 0,
    op: "type",
    label: `Type “${query}”`,
    arg: query,
    submit: true,
  });
  return steps;
}

/**
 * "Open and search conduct" / "open search for cats" / "open google and search X"
 * — when the user omits the app, open the default browser and search.
 */
function planOpenAndSearch(raw: string): TaskPlan | null {
  const t = raw.trim();
  // open [app/site]? and? search [for]? QUERY
  const m = t.match(
    /^\s*(?:open|launch|start)\s+(?:(?:the\s+)?(.+?)\s+)?(?:and\s+)?(?:then\s+)?(?:search(?:\s+for)?|look\s+up|google|bing)\s+(.+?)\s*[.?!]*\s*$/i
  );
  // "open and search X" — group1 empty/undefined, group2 = query
  if (!m) {
    // Bare: open and search X
    const m2 = t.match(
      /^\s*(?:open|launch|start)\s+and\s+(?:search(?:\s+for)?|look\s+up)\s+(.+?)\s*[.?!]*\s*$/i
    );
    if (!m2) return null;
    return buildBrowserSearchPlan(m2[1].trim(), null);
  }

  let target = (m[1] || "").trim();
  let query = (m[2] || "").trim();
  if (!query) return null;

  // STT sometimes puts junk in target: "and", "the", "Open"
  if (isBogusOpenTarget(target)) target = "";

  // "open search conduct" → m may capture target="search" incorrectly — fix
  if (/^(search|look|google|bing)$/i.test(target)) {
    target = "";
  }

  query = cleanQuery(query);
  if (!query) return null;

  const site = target
    ? resolveSite(target) || findSiteInText(target)
    : findSiteInText(t);
  const app = target
    ? resolveApp(target) || (site ? defaultBrowser() : null)
    : null;

  return buildBrowserSearchPlan(query, site, app);
}

function buildBrowserSearchPlan(
  query: string,
  site: SiteEntry | null,
  appHint?: AppEntry | null
): TaskPlan {
  const browser = appHint || defaultBrowser();
  const su = site ? buildSiteSearchUrl(site, query) : null;
  // Env template only — no hardcoded engine brands in logic
  const searchUrl = su || webSearchUrl(query);

  const steps: PlanStep[] = [
    {
      id: 1,
      op: "open",
      label: site
        ? `Search “${query}” on ${site.id}`
        : `Search “${query}”`,
      target: browser.id,
      arg: searchUrl,
      processName: browser.process,
      titleHints: [...browser.titleHints, ...(site?.aliases || [])],
    },
    {
      id: 2,
      op: "wait_for",
      label: "Wait until browser is ready",
      waitKind: "window",
      target: browser.id,
      processName: browser.process,
      titleHints: browser.titleHints,
    },
  ];

  return {
    multi: true,
    useExecutor: true,
    steps: renumber(steps),
    reason: `open+search “${query}”`,
  };
}

/** Open a concrete URL in the default (or preferred) browser. */
function buildOpenUrlPlan(url: string, label?: string): TaskPlan {
  const browser = defaultBrowser();
  return {
    multi: false,
    useExecutor: true,
    steps: renumber([
      {
        id: 1,
        op: "open",
        label: label || `Open ${url}`,
        target: browser.id,
        arg: url,
        processName: browser.process,
        titleHints: browser.titleHints,
      },
      {
        id: 2,
        op: "wait_for",
        label: "Wait until browser is ready",
        waitKind: "window",
        target: browser.id,
        processName: browser.process,
        titleHints: browser.titleHints,
      },
    ]),
    reason: `open url ${url}`,
  };
}

/** App names that are STT/parser garbage — never open these as programs. */
function isBogusOpenTarget(name: string): boolean {
  const t = (name || "").toLowerCase().trim();
  if (!t) return true;
  if (
    /^(open|launch|start|and|then|the|a|an|it|that|this|please|for|me|my|app|application|program|window)$/i.test(
      t
    )
  ) {
    return true;
  }
  // Single generic verbs that slipped through
  if (/^(search|find|click|type|go|show)$/i.test(t)) return true;
  return false;
}

/**
 * Open a website by name/URL — no brand lists.
 *
 * Rules (in order):
 *  1. Desktop app match → not a website (return null)
 *  2. Path/drive → not a website
 *  3. Concrete URL / domain / catalog site → open that URL
 *  4. Explicit web language ("website", "site", …) → web search for the name
 *  5. Otherwise null (let planOpenAnything handle apps)
 */
function planOpenWebsite(raw: string): TaskPlan | null {
  const t = raw.trim();
  const m = t.match(
    /^\s*(?:open|launch|start|go\s+to|visit|browse)\s+(?:the\s+)?(.+?)\s*[.?!]*\s*$/i
  );
  if (!m) return null;
  const target = m[1].trim();
  if (isBogusOpenTarget(target)) return null;

  const brand = cleanWebName(target);
  if (resolveExplorerPath(target) || resolveExplorerPath(brand)) return null;

  // Known local app → not web
  if (
    (resolveApp(brand) || resolveApp(target)) &&
    !resolveSite(brand) &&
    !findSiteInText(target)
  ) {
    return null;
  }

  // 3) Concrete URL
  const direct =
    resolveWebsiteUrl(target) ||
    resolveWebsiteUrl(brand) ||
    null;
  if (direct) {
    return buildOpenUrlPlan(direct, `Open ${direct}`);
  }

  // 4) User said "website/site/page" (or similar) → search for the name
  const wantsWeb =
    /\b(website|web\s*site|web\s*page|site|page|homepage|url|online)\b/i.test(
      target
    ) || /\b(website|web\s*site|site)\b/i.test(t);

  if (wantsWeb && brand) {
    // Search is the grounded non-hardcoded way to find any site by name
    return buildOpenUrlPlan(
      webSearchUrl(brand),
      `Open web results for “${brand}”`
    );
  }

  return null;
}

function planOpenAnything(raw: string): TaskPlan {
  // Prefer website plan when applicable
  const web = planOpenWebsite(raw);
  if (web) return web;

  const rest = raw
    .replace(/^\s*(open|launch|start)\b\s*/i, "")
    .trim();
  let head = rest.split(/\s+and\s+|\s+then\s+/i)[0].trim();
  if (isBogusOpenTarget(head)) head = "";

  const site = head ? resolveSite(head) || findSiteInText(head) : null;
  const webUrl = head ? resolveWebsiteUrl(head) : null;
  const pathArg =
    (head ? resolveExplorerPath(head) : null) ||
    (rest ? resolveExplorerPath(rest) : null);
  const explorer = resolveApp("explorer") || resolveApp("file explorer");
  // Never open a random "app" string as a program name (e.g. "Cartesia")
  const appResolved = head ? resolveApp(head) : null;
  const app =
    appResolved ||
    (pathArg ? explorer : null) ||
    (site || webUrl ? defaultBrowser() : null);
  const url = site?.url || webUrl || pathArg || undefined;

  if (!app && !site && !pathArg && !webUrl) {
    // Unknown name (e.g. "open cartesia") → web search, not empty browser
    if (head) {
      return buildOpenUrlPlan(
        webSearchUrl(head),
        `Look up “${head}”`
      );
    }
    // Bare "open" with nothing else
    const browser = defaultBrowser();
    return {
      multi: false,
      useExecutor: true,
      steps: renumber([
        {
          id: 1,
          op: "open",
          label: `Open ${browser.id}`,
          target: browser.id,
          processName: browser.process,
          titleHints: browser.titleHints,
        },
        {
          id: 2,
          op: "wait_for",
          label: "Wait until ready",
          waitKind: "window",
          target: browser.id,
          processName: browser.process,
          titleHints: browser.titleHints,
        },
      ]),
      reason: "open with no target → default browser",
    };
  }

  const resolved =
    pathArg ? explorer || app || defaultBrowser() : app || defaultBrowser();
  const steps: PlanStep[] = [
    {
      id: 1,
      op: "open",
      label: url
        ? `Open ${resolved?.id || "browser"} → ${url}`
        : site
          ? `Open ${resolved.id} → ${site.id}`
          : `Open ${resolved.id || head}`,
      target: resolved?.id || (pathArg ? "explorer" : "browser"),
      arg: url,
      processName: resolved?.process || (pathArg ? "explorer" : undefined),
      titleHints: [
        ...(resolved?.titleHints || []),
        ...(site?.aliases || []),
        head,
      ].filter(Boolean) as string[],
    },
    {
      id: 2,
      op: "wait_for",
      label: "Wait until ready",
      waitKind: "window",
      target: resolved?.id || "browser",
      processName: resolved?.process || (pathArg ? "explorer" : undefined),
      titleHints: [
        ...(resolved?.titleHints || []),
        ...(site?.aliases || []),
        head,
      ].filter(Boolean) as string[],
    },
  ];
  return {
    multi: false,
    useExecutor: true,
    steps,
    reason: pathArg
      ? `single open explorer path ${pathArg}`
      : url
        ? `open url ${url}`
        : "single open via executor",
  };
}

// --- helpers --------------------------------------------------------------

/**
 * Map spoken destinations to Explorer-openable paths.
 * e.g. "local disc" / "this pc" → shell:MyComputerFolder, "C drive" → C:\
 * Also: "new Volume D disk", "volume D", "D disk"
 */
function resolveExplorerPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const original = raw.trim().replace(/[.?!]+$/g, "");

  // Absolute Windows path first
  if (/^[a-z]:\\/i.test(original) || /^\\\\/.test(original)) {
    return original;
  }
  if (/^shell:/i.test(original)) return original;

  // Drive letter anywhere in the phrase (volume D, new Volume D disk, D drive…)
  const letter = extractDriveLetter(original);
  if (letter) return `${letter}:\\`;

  let t = original
    .toLowerCase()
    .replace(/\b(the|my|to|into|folder|window|new)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // STT often says "disp" for "disk"
  t = t.replace(/\bdisp\b/g, "disk");

  if (
    /^(local\s+)?(disk|disc|drive)s?$/.test(t) ||
    /^(this\s+)?pc$/.test(t) ||
    /^my\s+computer$/.test(t) ||
    /^computer$/.test(t) ||
    /^local\s+(disk|disc|drive)s?$/.test(t)
  ) {
    return "shell:MyComputerFolder";
  }
  if (/^downloads?$/.test(t)) return "shell:Downloads";
  if (/^documents?$/.test(t)) return "shell:Personal";
  if (/^desktop$/.test(t)) return "shell:Desktop";
  if (/^pictures?$/.test(t)) return "shell:My Pictures";
  if (/^music$/.test(t)) return "shell:My Music";
  if (/^videos?$/.test(t)) return "shell:My Video";
  if (/^home$/.test(t) || /^user\s*folder$/.test(t)) return "shell:Profile";

  // "C drive" / "drive C" / "C:" / "C disk" (whole string)
  const drive = t.match(
    /^(?:drive\s+)?([a-z])(?:\s*(?:drive|disk|disc|:))?$|^(?:([a-z]):\\?)$/i
  );
  if (drive) {
    const L = (drive[1] || drive[2] || "").toUpperCase();
    if (L) return `${L}:\\`;
  }

  return null;
}

/** True for Explorer path args (drives, shell: folders, UNC). */
function isFilesystemOpenArg(arg: string): boolean {
  return (
    /^[a-z]:\\/i.test(arg) ||
    /^shell:/i.test(arg) ||
    /^\\\\/.test(arg)
  );
}

/**
 * Spoken drive phrases → letter.
 * "volume D", "new Volume D disk", "D drive", "drive D", "D:", "disk D"
 */
function extractDriveLetter(raw: string): string | null {
  const t = raw
    .toLowerCase()
    .replace(/\bdisp\b/g, "disk")
    .replace(/\s+/g, " ")
    .trim();

  const patterns: RegExp[] = [
    /\b(?:new\s+)?volume\s+([a-z])(?:\s*(?:disk|disc|drive))?\b/i,
    /\b(?:disk|disc|drive)\s+([a-z])\b/i,
    /\b([a-z])\s*(?:drive|disk|disc|volume)\b/i,
    /\b([a-z]):(?:\\|\b)/i,
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m?.[1] && /^[a-z]$/i.test(m[1])) {
      return m[1].toUpperCase();
    }
  }
  return null;
}

/**
 * "folder called Migration", "folder named Foo", "the Migration folder"
 */
function extractFolderName(raw: string): string | null {
  const t = raw.replace(/\s+/g, " ").trim();

  const patterns: RegExp[] = [
    // folder called/named Migration [open that]
    /\bfolder\s+(?:called|named|titled)\s+["']?([A-Za-z0-9][\w .'-]{0,80}?)["']?(?=\s+(?:open|and|then|please|there|,|\.|$)|\s*$)/i,
    // open the folder Migration / open folder Migration
    /\b(?:open|go to|navigate to)\s+(?:the\s+)?folder\s+["']?([A-Za-z0-9][\w .'-]{0,80}?)["']?(?=\s|$)/i,
    // the Migration folder
    /\bthe\s+["']?([A-Za-z0-9][\w .'-]{0,40}?)["']?\s+folder\b/i,
  ];

  for (const re of patterns) {
    const m = t.match(re);
    if (!m?.[1]) continue;
    let name = m[1]
      .replace(/\b(open\s+that|open\s+it|please|for me)\b/gi, "")
      .replace(/[.?!,"']+$/g, "")
      .trim();
    // Drop trailing junk words from STT
    name = name
      .replace(/\s+(open|that|it|please)$/i, "")
      .trim();
    if (
      name.length >= 1 &&
      name.length <= 80 &&
      !/^(the|a|an|new|local|disk|disc|drive|volume)$/i.test(name)
    ) {
      return name;
    }
  }
  return null;
}

/**
 * Prefer opening Explorer to D:\ or D:\Migration instead of inventing app names.
 */
export interface FolderResolution { status: "exact" | "single-close" | "multiple-close" | "not-found"; matches: string[]; }

export function resolveFolderRequest(basePath: string, requested: string): FolderResolution {
  let names: string[];
  try { names = fs.readdirSync(basePath, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name); }
  catch { return { status: "not-found", matches: [] }; }
  const wanted = requested.trim().toLocaleLowerCase();
  const exact = names.find(name => name.toLocaleLowerCase() === wanted);
  if (exact) return { status: "exact", matches: [exact] };
  const distance = (left: string, right: string): number => {
    const row = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let i = 1; i <= left.length; i++) {
      let diagonal = row[0]; row[0] = i;
      for (let j = 1; j <= right.length; j++) {
        const above = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1));
        diagonal = above;
      }
    }
    return row[right.length];
  };
  const close = names.map(name => ({ name, distance: distance(wanted, name.toLocaleLowerCase()) }))
    .filter(candidate => candidate.distance <= Math.max(2, Math.ceil(Math.max(wanted.length, candidate.name.length) * 0.18)))
    .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name)).slice(0, 5).map(candidate => candidate.name);
  return close.length === 1 ? { status: "single-close", matches: close } : close.length > 1 ? { status: "multiple-close", matches: close } : { status: "not-found", matches: [] };
}
function planExplorerFilesystem(raw: string): TaskPlan | null {
  const drive = extractDriveLetter(raw);
  let folder = extractFolderName(raw);
  const looksFs =
    !!drive ||
    !!folder ||
    /\b(disk|disc|drive|volume|folder|directory|file explorer|this pc)\b/i.test(
      raw
    );

  if (!looksFs) return null;
  // Need at least a drive or a named folder; avoid stealing "open chrome"
  if (!drive && !folder) return null;
  if (!drive && folder) {
    // Folder only without drive: still open via click in current Explorer
    // Only take this path when utterance is clearly folder-centric
    if (!/\bfolder\b/i.test(raw)) return null;
  }

  // Don't steal normal app opens ("open chrome and …") unless drive/volume language present
  if (!drive && !/\bfolder\b/i.test(raw)) return null;
  const appHint = resolveApp(raw);
  if (appHint && appHint.id !== "explorer" && !drive && !folder) {
    return null;
  }
  // "open edge and …" without drive words
  if (
    appHint &&
    appHint.id !== "explorer" &&
    !drive &&
    !/\b(disk|disc|drive|volume|folder)\b/i.test(raw)
  ) {
    return null;
  }

  const explorer =
    resolveApp("explorer") || resolveApp("file explorer") || {
      id: "explorer",
      aliases: ["explorer"],
      cmd: "explorer",
      process: "explorer",
      titleHints: ["file explorer", "explorer"],
    };

  let pathArg: string;
  if (drive && folder) {
    const basePath = `${drive}:\\`;
    const resolution = resolveFolderRequest(basePath, folder);
    if (resolution.status === "exact") folder = resolution.matches[0];
    else if (resolution.status === "single-close") {
      const match = resolution.matches[0];
      return { multi: true, useExecutor: false, steps: [], reason: "folder name needs confirmation", clarification: `I found '${match}'. Should I open it?`, resumeCommand: `Open ${drive} drive and then open the ${match} folder` };
    } else if (resolution.status === "multiple-close") {
      return { multi: true, useExecutor: false, steps: [], reason: "multiple close folder matches", clarification: `I found: ${resolution.matches.map(name => `'${name}'`).join(", ")}. Which one should I open?` };
    } else {
      return { multi: true, useExecutor: false, steps: [], reason: "folder not found", clarification: `I could not find '${folder}' in ${basePath}.` };
    }
    pathArg = path.join(basePath, folder);
  } else if (drive) {
    pathArg = `${drive}:\\`;
  } else {
    // Folder only — open via click after ensuring explorer (no path)
    const steps: PlanStep[] = [
      {
        id: 1,
        op: "open",
        label: "Open explorer",
        target: explorer.id,
        processName: explorer.process,
        titleHints: explorer.titleHints,
      },
      {
        id: 2,
        op: "wait_for",
        label: "Wait until explorer is ready",
        waitKind: "window",
        target: explorer.id,
        processName: explorer.process,
        titleHints: explorer.titleHints,
      },
      {
        id: 3,
        op: "click",
        label: `Open folder “${folder}”`,
        target: folder!,
      },
    ];
    return {
      multi: true,
      useExecutor: true,
      steps,
      reason: "explorer folder by name (no drive)",
    };
  }

  const steps: PlanStep[] = [
    {
      id: 1,
      op: "open",
      label: folder
        ? `Open Explorer → ${drive}:\\${folder}`
        : `Open Explorer → ${drive}:\\`,
      target: explorer.id,
      arg: pathArg,
      processName: explorer.process,
      titleHints: [
        ...explorer.titleHints,
        drive ? `${drive}:` : "",
        folder || "",
      ].filter(Boolean),
    },
    {
      id: 2,
      op: "wait_for",
      label: "Wait until Explorer is ready",
      waitKind: "window",
      target: explorer.id,
      processName: explorer.process,
      titleHints: explorer.titleHints,
    },
  ];

  // If we only opened the drive root but folder was requested and path join
  // might fail (spaces), still have folder in pathArg already.
  // Optional: if folder name has characters path can't use, fall back to click
  if (folder && /[<>:"|?*]/.test(folder)) {
    steps[0].arg = `${drive}:\\`;
    steps[0].label = `Open Explorer → ${drive}:\\`;
    steps.push({
      id: 3,
      op: "click",
      label: `Open folder “${folder}”`,
      target: folder,
    });
  }

  return {
    multi: steps.filter((s) => s.op !== "wait_for").length >= 2 || !!folder,
    useExecutor: true,
    steps: renumber(steps),
    reason: folder
      ? `explorer path ${drive}:\\ + folder “${folder}”`
      : `explorer drive ${drive}:\\`,
  };
}

function interleaveWaits(steps: PlanStep[]): PlanStep[] {
  const out: PlanStep[] = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    out.push(s);
    if (s.op === "open") {
      const next = steps[i + 1];
      if (!next || next.op !== "wait_for") {
        out.push({
          id: 0,
          op: "wait_for",
          label: `Wait until ${s.target || "app"} is ready`,
          waitKind: "window",
          target: s.target,
          processName: s.processName,
          titleHints: s.titleHints,
        });
      }
    }
  }
  return out;
}

function renumber(steps: PlanStep[]): PlanStep[] {
  return steps.map((s, i) => ({ ...s, id: i + 1 }));
}

function extractSearchFromClause(
  clause: string,
  site: SiteEntry | null
): string | null {
  // search for X / search X
  let q =
    extractAfter(clause, /\b(?:search(?:\s+for)?|look up|query)\s+/i) ||
    extractBetween(clause, /\bsearch\s+/i, /\s+and\s+/i);

  if (site) {
    const alts = site.aliases.map(escapeRe).join("|");
    const m1 = clause.match(
      new RegExp(
        `\\b(?:in\\s+|on\\s+)?(?:${alts})\\s+search\\s+(.+)$`,
        "i"
      )
    );
    if (m1) q = cleanQuery(m1[1]);
    const m2 = clause.match(
      new RegExp(
        `\\bsearch(?:\\s+for)?\\s+(.+?)\\s+on\\s+(?:${alts})\\b`,
        "i"
      )
    );
    if (m2) q = cleanQuery(m2[1]);
    // strip site name if it leaked into query
    if (q) {
      for (const al of site.aliases) {
        q = q.replace(new RegExp(`\\b${escapeRe(al)}\\b`, "ig"), " ");
      }
      q = cleanQuery(q);
      if (site.aliases.some((a) => a === q?.toLowerCase()) || q === site.id) {
        q = null;
      }
    }
  }
  return q && q.length > 0 ? q : null;
}

function extractOnSite(clause: string): SiteEntry | null {
  const m = clause.match(/\bon\s+([a-z0-9][\w\s.-]{1,40})$/i);
  if (!m) return null;
  return resolveSite(m[1].trim()) || findSiteInText(m[1]);
}

function extractAfterVerb(text: string, verb: RegExp): string | null {
  // Group alternation so "\\s+" applies to the whole verb, not only the last alt
  const re = new RegExp("(?:" + verb.source + ")\\s+", "i");
  return extractAfter(text, re);
}

function extractAfter(original: string, re: RegExp): string | null {
  const m = original.match(re);
  if (!m || m.index == null) return null;
  let rest = original.slice(m.index + m[0].length).trim();
  rest = rest.split(
    /(?:\s+and\s+(?:then\s+)?)?(?:,\s*)?\b(?:then|after|next)\b/i
  )[0];
  rest = rest.replace(/[.?!]+$/, "").trim();
  return rest ? cleanQuery(rest) : null;
}

function extractBetween(
  original: string,
  start: RegExp,
  end: RegExp
): string | null {
  const s = original.match(start);
  if (!s || s.index == null) return null;
  const after = original.slice(s.index + s[0].length);
  const e = after.search(end);
  const mid = (e >= 0 ? after.slice(0, e) : after).trim();
  return mid ? cleanQuery(mid) : null;
}

function cleanQuery(s: string): string {
  let out = s
    .replace(/^\s*for\s+/i, "")
    .replace(/\b(please|for me)\b/gi, "")
    .replace(/,\s*$/g, "")
    .replace(/\s+/g, " ")
    .replace(/^["']|["']$/g, "")
    .trim();
  // Strip trailing "and play …" only when there is content before it
  out = out.replace(
    /\s+and\s+(?:then\s+)?(?:play|click|open)\b[\s\S]*$/i,
    ""
  ).trim();
  return out;
}

function cleanTarget(s: string): string {
  return s
    .replace(/^\s*(click|press|tap|select|play|close|hit)\s+/i, "")
    .replace(/\b(please|for me)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function inferSingleOp(t: string): StepOp {
  if (/\b(where|show me|find|locate)\b/i.test(t)) return "find";
  if (/\b(open|launch|start)\b/i.test(t)) return "open";
  if (/\b(click|press|close|play|select)\b/i.test(t)) return "click";
  if (/\b(type|search|write)\b/i.test(t)) return "type";
  return "click";
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
