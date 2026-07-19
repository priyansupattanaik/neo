import * as fs from "fs";
import * as path from "path";

const SAFE_KEYS = ["alwaysOnTop", "cursorBuddyEnabled", "autoClickEnabled"] as const;
const LEGACY_DIRECTORIES = ["neo-windows"];
const MARKER = ".neo-settings-migration-v1.json";

export interface SettingsMigrationStatus {
  state: "migrated" | "already_checked" | "no_legacy_data" | "target_exists" | "invalid_legacy_data";
  sourcePath: string;
  sourcePaths: string[];
  markerPath: string;
  migratedKeys: string[];
  cleanupAvailable: boolean;
}

export function migrateLegacyUxSettings(targetDirectory: string, legacyDirectory?: string): SettingsMigrationStatus {
  const target = path.resolve(targetDirectory);
  const candidates = (legacyDirectory ? [legacyDirectory] : LEGACY_DIRECTORIES.map(name => path.join(process.env.APPDATA || "", name)))
    .map(directory => path.resolve(directory))
    .filter(directory => directory !== target);
  const sourcePaths = candidates.map(directory => path.join(directory, "settings.json")).filter(source => fs.existsSync(source));
  const sourcePath = sourcePaths[0] || path.join(candidates[0] || target, "settings.json");
  const markerPath = path.join(target, MARKER);
  if (fs.existsSync(markerPath)) {
    const marker = JSON.parse(fs.readFileSync(markerPath, "utf8")) as { sourcePaths?: string[] };
    const markedSources = marker.sourcePaths?.length ? marker.sourcePaths : sourcePaths;
    return { state: "already_checked", sourcePath: markedSources[0] || sourcePath, sourcePaths: markedSources, markerPath, migratedKeys: [], cleanupAvailable: markedSources.some(source => fs.existsSync(path.dirname(source))) };
  }
  fs.mkdirSync(target, { recursive: true });
  if (!sourcePaths.length) return mark({ state: "no_legacy_data", sourcePath, sourcePaths: [], markerPath, migratedKeys: [], cleanupAvailable: false });
  const targetPath = path.join(target, "settings.json");
  if (fs.existsSync(targetPath)) return mark({ state: "target_exists", sourcePath, sourcePaths, markerPath, migratedKeys: [], cleanupAvailable: true });
  const migrated: Record<string, boolean> = {};
  try {
    for (const source of sourcePaths) {
      const stat = fs.statSync(source);
      if (stat.size > 1_000_000) throw new Error("legacy settings file is too large");
      const parsed = JSON.parse(fs.readFileSync(source, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
      for (const key of SAFE_KEYS) if (typeof parsed[key] === "boolean") migrated[key] = parsed[key];
    }
  } catch {
    return mark({ state: "invalid_legacy_data", sourcePath, sourcePaths, markerPath, migratedKeys: [], cleanupAvailable: false });
  }
  const temporary = `${targetPath}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, JSON.stringify(migrated, null, 2), { encoding: "utf8", flag: "wx" });
  fs.renameSync(temporary, targetPath);
  const verified = JSON.parse(fs.readFileSync(targetPath, "utf8")) as Record<string, unknown>;
  if (Object.keys(verified).some(key => !SAFE_KEYS.includes(key as typeof SAFE_KEYS[number])) || Object.values(verified).some(value => typeof value !== "boolean")) throw new Error("Migrated settings validation failed");
  return mark({ state: "migrated", sourcePath, sourcePaths, markerPath, migratedKeys: Object.keys(migrated), cleanupAvailable: true });
}

export function cleanupMigratedLegacyData(status: SettingsMigrationStatus): boolean {
  if (!status.cleanupAvailable || !fs.existsSync(status.markerPath)) return false;
  const marker = JSON.parse(fs.readFileSync(status.markerPath, "utf8")) as { state?: string; sourcePaths?: string[] };
  if (!marker.sourcePaths?.length || !["migrated", "target_exists", "already_checked"].includes(String(marker.state))) return false;
  const expected = status.sourcePaths.map(source => path.resolve(source)).sort();
  const marked = marker.sourcePaths.map(source => path.resolve(source)).sort();
  if (JSON.stringify(expected) !== JSON.stringify(marked)) return false;
  for (const source of marked) {
    const directory = path.dirname(source);
    if (!fs.existsSync(source)) continue;
    fs.rmSync(directory, { recursive: true, force: false });
  }
  return marked.every(source => !fs.existsSync(path.dirname(source)));
}

function mark(status: SettingsMigrationStatus): SettingsMigrationStatus {
  fs.writeFileSync(status.markerPath, JSON.stringify({ version: 1, checkedAt: new Date().toISOString(), state: status.state, sourcePaths: status.sourcePaths, migratedKeys: status.migratedKeys }, null, 2), { encoding: "utf8", flag: "wx" });
  return status;
}