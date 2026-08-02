/**
 * App / site catalog — data only (no planning logic).
 *
 * Defaults are optional seeds; full control via env:
 *   NEO_DEFAULT_BROWSER=<app id>
 *   NEO_CATALOG_JSON={"apps":[...],"sites":[...]}
 *   NEO_USE_DEFAULT_CATALOG=false  → start empty, only NEO_CATALOG_JSON
 *
 * Sites may define searchUrlTemplate with {q} for any web property —
 * the planner never special-cases a brand.
 */

export interface AppEntry {
  id: string;
  aliases: string[];
  cmd: string;
  process: string;
  titleHints: string[];
}

export interface SiteEntry {
  id: string;
  aliases: string[];
  url: string;
  /** Optional: e.g. https://example.com/search?q={q} */
  searchUrlTemplate?: string;
  searchHotkey?: string;
  searchNames: string[];
  browserIds?: string[];
}

export interface Catalog {
  defaultBrowserId: string;
  apps: AppEntry[];
  sites: SiteEntry[];
  timing: {
    pollIntervalMs: number;
    openReadyTimeoutMs: number;
    controlTimeoutMs: number;
    resultsTimeoutMs: number;
    typeSettleMs: number;
  };
}

/** Optional built-in seeds (disabled with NEO_USE_DEFAULT_CATALOG=false). */
function defaultApps(): AppEntry[] {
  return [
    {
      id: "msedge",
      aliases: ["edge", "msedge", "microsoft edge"],
      cmd: "msedge",
      process: "msedge",
      titleHints: ["edge", "microsoft edge"],
    },
    {
      id: "chrome",
      aliases: ["chrome", "google chrome"],
      cmd: "chrome",
      process: "chrome",
      titleHints: ["chrome", "google chrome"],
    },
    {
      id: "firefox",
      aliases: ["firefox", "mozilla firefox"],
      cmd: "firefox",
      process: "firefox",
      titleHints: ["firefox", "mozilla"],
    },
    {
      id: "browser",
      aliases: ["browser", "web browser", "default browser"],
      cmd:
        process.env.NEO_DEFAULT_BROWSER?.trim() ||
        process.env.DEFAULT_BROWSER?.trim() ||
        "msedge",
      process:
        process.env.NEO_DEFAULT_BROWSER?.trim() ||
        process.env.DEFAULT_BROWSER?.trim() ||
        "msedge",
      titleHints: ["browser"],
    },
    {
      id: "notepad",
      aliases: ["notepad"],
      cmd: "notepad",
      process: "notepad",
      titleHints: ["notepad"],
    },
    {
      id: "explorer",
      aliases: ["explorer", "file explorer", "files"],
      cmd: "explorer",
      process: "explorer",
      titleHints: ["file explorer", "explorer"],
    },
    {
      id: "calc",
      aliases: ["calc", "calculator"],
      cmd: "calc",
      process: "calculatorapp",
      titleHints: ["calculator"],
    },
    {
      id: "vscode",
      aliases: [
        "vscode",
        "vs code",
        "visual studio code",
        "code",
        "code editor",
      ],
      // `code` CLI when installed; shell start also resolves "Code" app name on Windows
      cmd: "code",
      process: "code",
      titleHints: ["visual studio code", "vscode", "code"],
    },
  ];
}


/** Strip filler words from a spoken web target. */
export function cleanWebName(spoken: string): string {
  return (spoken || "")
    .toLowerCase()
    .replace(/\b(the|a|an)\b/g, " ")
    .replace(
      /\b(website|web\s*site|web\s*page|site|page|homepage|home\s*page|portal|url|link|dot\s*com)\b/gi,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Resolve spoken text to a concrete URL without brand hardcoding:
 *  1) already a URL / domain
 *  2) entry from NEO_CATALOG_JSON sites only
 *  3) null → caller should use webSearchUrl()
 */
export function resolveWebsiteUrl(spoken: string): string | null {
  const raw = (spoken || "").trim();
  if (!raw) return null;

  if (/^https?:\/\//i.test(raw)) return raw.replace(/[.,;)+]+$/, "");
  // bare domain: example.com / foo.ai/path
  if (/^[\w-]+(\.[\w-]+)+(\/[\w./?%&=+-]*)?$/i.test(raw) && !/\s/.test(raw)) {
    return `https://${raw.replace(/[.,;)+]+$/, "")}`;
  }

  const name = cleanWebName(raw);
  if (!name) return null;

  // Catalog only (env-provided)
  const site = resolveSite(name) || findSiteInText(name) || findSiteInText(raw);
  if (site?.url) return site.url;

  // Desktop app name — not a website
  if (resolveApp(name) || resolveApp(raw)) return null;

  return null;
}

/**
 * Build a web search URL from env template.
 * NEO_WEB_SEARCH_TEMPLATE=https://www.google.com/search?q={q}
 */
export function webSearchUrl(query: string): string {
  const q = (query || "").trim();
  const template =
    process.env.NEO_WEB_SEARCH_TEMPLATE?.trim() ||
    process.env.WEB_SEARCH_URL?.trim() ||
    "https://www.google.com/search?q={q}";
  return template.replace(/\{q\}/gi, encodeURIComponent(q));
}

export function buildSiteSearchUrl(
  site: SiteEntry,
  query: string
): string | null {
  const q = (query || "").trim();
  if (!q || !site.searchUrlTemplate) return null;
  return site.searchUrlTemplate.replace(/\{q\}/gi, encodeURIComponent(q));
}

function envInt(name: string, fallback: number): number {
  const v = process.env[name];
  if (!v) return fallback;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function envBool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v == null || v === "") return fallback;
  return /^(1|true|yes|on)$/i.test(v);
}

function loadCatalog(): Catalog {
  const useDefaults = envBool("NEO_USE_DEFAULT_CATALOG", true);
  const defaultBrowserId = (
    process.env.NEO_DEFAULT_BROWSER ||
    process.env.DEFAULT_BROWSER ||
    "browser"
  )
    .toLowerCase()
    .trim();

  // Apps: optional OS seeds (browser/explorer). Sites: env catalog only.
  let apps = useDefaults
    ? defaultApps().map((a) => ({ ...a, aliases: [...a.aliases] }))
    : [];
  let sites: SiteEntry[] = [];

  const rawJson = process.env.NEO_CATALOG_JSON?.trim();
  if (rawJson) {
    try {
      const extra = JSON.parse(rawJson) as {
        apps?: AppEntry[];
        sites?: SiteEntry[];
        defaultBrowserId?: string;
      };
      if (Array.isArray(extra.apps)) {
        for (const a of extra.apps) {
          if (!a?.id || !a?.cmd) continue;
          apps = apps.filter((x) => x.id !== a.id);
          apps.push({
            id: a.id,
            aliases: a.aliases?.length ? a.aliases : [a.id],
            cmd: a.cmd,
            process: a.process || a.cmd,
            titleHints: a.titleHints?.length ? a.titleHints : [a.id],
          });
        }
      }
      if (Array.isArray(extra.sites)) {
        for (const s of extra.sites) {
          if (!s?.id || !s?.url) continue;
          sites = sites.filter((x) => x.id !== s.id);
          sites.push({
            id: s.id,
            aliases: s.aliases?.length ? s.aliases : [s.id],
            url: s.url,
            searchUrlTemplate: s.searchUrlTemplate,
            searchHotkey: s.searchHotkey,
            searchNames: s.searchNames?.length ? s.searchNames : ["search"],
            browserIds: s.browserIds,
          });
        }
      }
      if (extra.defaultBrowserId) {
        // handled below via env or this override
      }
    } catch (err) {
      console.warn(
        "[Catalog] NEO_CATALOG_JSON parse failed:",
        err instanceof Error ? err.message : err
      );
    }
  }

  const browserOk = apps.some(
    (a) => a.id === defaultBrowserId || a.aliases.includes(defaultBrowserId)
  );
  const resolvedBrowser = browserOk
    ? defaultBrowserId
    : apps[0]?.id || "browser";

  return {
    defaultBrowserId: resolvedBrowser,
    apps,
    sites,
    timing: {
      pollIntervalMs: envInt("NEO_POLL_MS", 350),
      openReadyTimeoutMs: envInt("NEO_OPEN_TIMEOUT_MS", 12_000),
      controlTimeoutMs: envInt("NEO_CONTROL_TIMEOUT_MS", 8_000),
      resultsTimeoutMs: envInt("NEO_RESULTS_TIMEOUT_MS", 15_000),
      typeSettleMs: envInt("NEO_TYPE_SETTLE_MS", 120),
    },
  };
}

let cached: Catalog | null = null;

export function getCatalog(): Catalog {
  if (!cached) cached = loadCatalog();
  return cached;
}

export function resetCatalogCache(): void {
  cached = null;
}

export function resolveApp(name: string): AppEntry | null {
  const cat = getCatalog();
  const key = (name || "").toLowerCase().trim();
  if (!key) return null;

  const byId = cat.apps.find((a) => a.id === key);
  if (byId) return byId;

  for (const a of cat.apps) {
    if (a.aliases.some((al) => al === key)) return a;
  }

  // Prefer longer alias matches
  let best: AppEntry | null = null;
  let bestLen = 0;
  for (const a of cat.apps) {
    for (const al of a.aliases) {
      if (al.length >= 2 && (key.includes(al) || al.includes(key))) {
        if (al.length > bestLen) {
          best = a;
          bestLen = al.length;
        }
      }
    }
    if (key.includes(a.id) && a.id.length > bestLen) {
      best = a;
      bestLen = a.id.length;
    }
  }
  if (best) return best;

  if (/\bbrowser\b/.test(key)) {
    return cat.apps.find((a) => a.id === cat.defaultBrowserId) || cat.apps[0] || null;
  }

  return null;
}

export function resolveSite(name: string): SiteEntry | null {
  const cat = getCatalog();
  const key = (name || "").toLowerCase().trim();
  if (!key) return null;

  for (const s of cat.sites) {
    if (s.id === key) return s;
    if (s.aliases.some((al) => al === key)) return s;
  }
  let best: SiteEntry | null = null;
  let bestLen = 0;
  for (const s of cat.sites) {
    for (const al of s.aliases) {
      if (al.length >= 2 && key.includes(al) && al.length > bestLen) {
        best = s;
        bestLen = al.length;
      }
    }
  }
  return best;
}

export function findSiteInText(text: string): SiteEntry | null {
  const t = (text || "").toLowerCase();
  const cat = getCatalog();
  const ranked = [...cat.sites].sort(
    (a, b) =>
      Math.max(...b.aliases.map((x) => x.length), b.id.length) -
      Math.max(...a.aliases.map((x) => x.length), a.id.length)
  );
  for (const s of ranked) {
    for (const al of [s.id, ...s.aliases]) {
      if (al.length >= 2 && t.includes(al.toLowerCase())) return s;
    }
  }
  return null;
}

export function defaultBrowser(): AppEntry {
  const cat = getCatalog();
  return (
    cat.apps.find((a) => a.id === cat.defaultBrowserId) ||
    cat.apps.find((a) => a.aliases.includes("browser")) ||
    cat.apps[0] || {
      id: "browser",
      aliases: ["browser"],
      cmd: process.env.NEO_DEFAULT_BROWSER || "msedge",
      process: process.env.NEO_DEFAULT_BROWSER || "msedge",
      titleHints: ["browser"],
    }
  );
}

export function timing() {
  return getCatalog().timing;
}
