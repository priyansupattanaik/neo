import { getActiveNativeCore } from "./native-core";
import { neoConfig } from "../config/neo-config";
import { currentTraceId } from "./trace";
import { redactForLog } from "./logging";

export interface MemoryMessage { role: "user" | "assistant"; content: string; }
export interface MemorySession { id: string; title: string; createdAt: number; updatedAt: number; messageCount: number; }
export interface MemorySearchHit {
  role: "user" | "assistant" | "system" | string;
  content: string;
  sessionId: string;
  createdAt: number;
  id: string;
}
export interface LayeredMemoryContext {
  summary: string;
  tokenEstimate: number;
  messages: MemoryMessage[];
  entities: Array<{ normalizedName: string; entityType: string; value: string; confidence: number }>;
  activeTask: null | { id: string; originalRequest: string; status: string; currentStep: number; steps: Array<{ ordinal: number; tool: string; status: string }> };
  recentTasks: Array<{ id: string; originalRequest: string; status: string; currentStep: number }>;
  recentActions: Array<{ traceId: string; actionType: string; targetSignature: string; result: string }>;
}

export class ConversationMemory {
  private sessionId: string | null = null;
  private loaded = false;
  private privateSession: boolean;
  private context: LayeredMemoryContext | null = null;
  constructor(private enabled = true, privateSession = false) { this.privateSession = privateSession; }

  async load(): Promise<MemoryMessage[]> {
    if (!this.enabled || this.loaded || this.privateSession) return [];
    const native = getActiveNativeCore();
    if (!native) return [];
    try {
      const initialized = await native.request("memory_init", {}, 5000);
      if (!initialized.success) throw new Error(initialized.structuredError?.message || "memory initialization failed");
      const latest = await native.request<{ found: boolean; session?: { id: string } }>("memory_latest_session", {});
      if (latest.success && latest.result?.found && latest.result.session) this.sessionId = latest.result.session.id;
      else {
        const created = await native.request<{ id: string }>("memory_create_session", { title: "Neo session" });
        if (!created.success || !created.result) throw new Error(created.structuredError?.message || "session creation failed");
        this.sessionId = created.result.id;
      }
      const config = neoConfig().memory;
      const context = await native.request<LayeredMemoryContext>("memory_get_context", { sessionId: this.sessionId, recentLimit: config.recentTurns, tokenBudget: config.tokenBudget });
      if (!context.success || !context.result) throw new Error(context.structuredError?.message || "memory context load failed");
      this.context = context.result;
      this.loaded = true;
      return (context.result.messages || []).filter(message => message.role === "user" || message.role === "assistant") as MemoryMessage[];
    } catch (error) {
      console.warn("[Neo] Durable memory unavailable:", error instanceof Error ? error.message : error);
      return [];
    }
  }

  async record(user: string, assistant: string, provider = "local-orchestrator", model = "deterministic"): Promise<void> {
    if (!this.enabled || this.privateSession) return;
    if (!this.loaded) await this.load();
    const native = getActiveNativeCore();
    if (!native || !this.sessionId) return;
    for (const message of [{ role: "user", content: user }, { role: "assistant", content: assistant }] as const) {
      const safeContent = String(redactForLog(message.content));
      const response = await native.request("memory_append_message", { sessionId: this.sessionId, role: message.role, content: safeContent, provider, model });
      if (!response.success) throw new Error(response.structuredError?.message || "message persistence failed");
    }
  }

  getContextSnapshot(): LayeredMemoryContext | null { return this.context; }

  /**
   * Search all past messages (FTS) so Neo can recall prior facts without a chat history UI.
   */
  async search(query: string, limit?: number): Promise<MemorySearchHit[]> {
    if (!this.enabled || this.privateSession) return [];
    const native = getActiveNativeCore();
    if (!native) return [];
    const cap = limit ?? neoConfig().memory.searchLimit;
    if (cap <= 0 || !query.trim()) return [];
    try {
      if (!this.loaded) await this.load();
      const response = await native.request<{ count: number; messages: MemorySearchHit[] }>(
        "memory_search",
        { query: query.trim(), limit: cap },
        4000
      );
      if (!response.success) return [];
      return (response.result?.messages || []).filter(
        (m) => m && typeof m.content === "string" && m.content.trim().length > 0
      );
    } catch {
      return [];
    }
  }

  /** Build a compact memory block for LLM / local planner injection. */
  async recallForQuery(query: string): Promise<string> {
    const snap = this.context;
    const parts: string[] = [];
    if (snap?.summary?.trim()) {
      parts.push(`Session notes:\n${snap.summary.trim().slice(0, 1200)}`);
    }
    if (snap?.entities?.length) {
      const ents = snap.entities
        .slice(0, 16)
        .map((e) => `- ${e.normalizedName}: ${e.value}`)
        .join("\n");
      if (ents) parts.push(`Known facts (prefer these when relevant):\n${ents}`);
    }
    const hits = await this.search(query);
    if (hits.length) {
      const lines = hits
        .slice(0, neoConfig().memory.searchLimit)
        .map((h) => `- ${h.role}: ${h.content.slice(0, 280)}`)
        .join("\n");
      parts.push(`Related past turns:\n${lines}`);
    }
    return parts.join("\n\n").slice(0, 4500);
  }

  async beginTask(originalRequest: string): Promise<string | null> {
    if (!this.enabled || this.privateSession) return null;
    if (!this.loaded) await this.load();
    const native = getActiveNativeCore(); if (!native || !this.sessionId) return null;
    const response = await native.request<{ id: string }>("memory_begin_task", { sessionId: this.sessionId, originalRequest });
    if (!response.success || !response.result) throw new Error(response.structuredError?.message || "task persistence failed");
    return response.result.id;
  }
  async recordTaskStep(taskId: string, ordinal: number, tool: string, args: unknown, status: string, observation: unknown, verification: unknown, error: unknown): Promise<void> {
    const native = getActiveNativeCore(); if (!native || !this.enabled || this.privateSession) return;
    const response = await native.request("memory_record_task_step", { taskId, ordinal, tool, argumentsJson: JSON.stringify(args ?? {}), status, observationJson: JSON.stringify(observation ?? {}), verificationJson: JSON.stringify(verification ?? {}), errorJson: JSON.stringify(error ?? {}) });
    if (!response.success) throw new Error(response.structuredError?.message || "task step persistence failed");
  }
  async finishTask(taskId: string, status: "complete" | "failed" | "cancelled", currentStep: number): Promise<void> {
    const native = getActiveNativeCore(); if (!native || !this.enabled || this.privateSession) return;
    const response = await native.request("memory_finish_task", { taskId, status, currentStep });
    if (!response.success) throw new Error(response.structuredError?.message || "task completion persistence failed");
  }
  async recordAction(actionType: string, targetSignature: string, result: string): Promise<void> {
    const native = getActiveNativeCore(); if (!native || !this.sessionId || !this.enabled || this.privateSession) return;
    const response = await native.request("memory_append_action", { sessionId: this.sessionId, traceId: currentTraceId() || "unscoped", actionType, targetSignature: targetSignature || "none", result });
    if (!response.success) throw new Error(response.structuredError?.message || "action persistence failed");
  }
  async upsertEntity(normalizedName: string, entityType: string, value: string, confidence: number): Promise<void> {
    const native = getActiveNativeCore(); if (!native || !this.sessionId || !this.enabled || this.privateSession) return;
    const response = await native.request("memory_upsert_entity", { sessionId: this.sessionId, normalizedName, entityType, value, confidence });
    if (!response.success) throw new Error(response.structuredError?.message || "entity persistence failed");
  }
  async updateSummary(summary: string): Promise<void> {
    const native = getActiveNativeCore(); if (!native || !this.sessionId || !this.enabled || this.privateSession) return;
    const response = await native.request("memory_update_summary", { sessionId: this.sessionId, summary });
    if (!response.success) throw new Error(response.structuredError?.message || "summary persistence failed");
  }
  async listSessions(): Promise<MemorySession[]> {
    if (!this.enabled || this.privateSession) return [];
    const native = getActiveNativeCore();
    if (!native) return [];
    await native.request("memory_init", {}, 5000);
    const response = await native.request<{ sessions: MemorySession[] }>("memory_list_sessions", {});
    if (!response.success) throw new Error(response.structuredError?.message || "session listing failed");
    return response.result?.sessions || [];
  }

  async createSession(title = "New conversation"): Promise<MemoryMessage[]> {
    if (!this.enabled || this.privateSession) return [];
    const native = getActiveNativeCore();
    if (!native) throw new Error("Native memory is unavailable");
    const response = await native.request<{ id: string }>("memory_create_session", { title });
    if (!response.success || !response.result) throw new Error(response.structuredError?.message || "session creation failed");
    this.sessionId = response.result.id;
    this.loaded = true;
    return [];
  }

  async resumeSession(sessionId: string): Promise<MemoryMessage[]> {
    if (!this.enabled || this.privateSession) return [];
    const native = getActiveNativeCore();
    if (!native) throw new Error("Native memory is unavailable");
    const response = await native.request<{ messages: Array<{ role: string; content: string }> }>("memory_get_messages", { sessionId, limit: 100 });
    if (!response.success) throw new Error(response.structuredError?.message || "session load failed");
    this.sessionId = sessionId;
    this.loaded = true;
    return (response.result?.messages || []).filter(message => message.role === "user" || message.role === "assistant") as MemoryMessage[];
  }

  async renameSession(sessionId: string, title: string): Promise<void> {
    const native = getActiveNativeCore();
    if (!native) throw new Error("Native memory is unavailable");
    const response = await native.request("memory_rename_session", { sessionId, title });
    if (!response.success) throw new Error(response.structuredError?.message || "session rename failed");
  }

  async deleteSession(sessionId: string): Promise<MemoryMessage[]> {
    const native = getActiveNativeCore();
    if (!native) throw new Error("Native memory is unavailable");
    const response = await native.request<{ deleted: boolean }>("memory_delete_session", { sessionId });
    if (!response.success || !response.result?.deleted) throw new Error(response.structuredError?.message || "session delete failed");
    if (this.sessionId !== sessionId) return [];
    this.sessionId = null;
    this.loaded = false;
    return this.load();
  }

  async exportSession(sessionId: string): Promise<{ session: MemorySession; messages: MemoryMessage[] }> {
    const sessions = await this.listSessions();
    const session = sessions.find(item => item.id === sessionId);
    if (!session) throw new Error("Conversation not found");
    const native = getActiveNativeCore();
    if (!native) throw new Error("Native memory is unavailable");
    const response = await native.request<{ messages: Array<{ role: string; content: string }> }>("memory_get_messages", { sessionId, limit: 100 });
    if (!response.success) throw new Error(response.structuredError?.message || "session export failed");
    return { session, messages: (response.result?.messages || []).filter(message => message.role === "user" || message.role === "assistant") as MemoryMessage[] };
  }
  async clearAll(): Promise<void> {
    const native = getActiveNativeCore();
    if (!native) throw new Error("Native memory is unavailable");
    const response = await native.request("memory_clear_all", {});
    if (!response.success) throw new Error(response.structuredError?.message || "history clear failed");
    this.sessionId = null;
    this.loaded = false;
  }

  setEnabled(enabled: boolean): void { this.enabled = enabled; }
  setPrivate(enabled: boolean): void {
    this.privateSession = enabled;
    if (enabled) { this.sessionId = null; this.loaded = true; }
    else { this.loaded = false; }
  }
  getSessionId(): string | null { return this.privateSession ? null : this.sessionId; }
}
