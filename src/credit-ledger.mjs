import fs from "node:fs";
import path from "node:path";

const MAX_PERSISTED_THREADS = 64;
const LEDGER_VERSION = 1;

function localDateKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function localMonthKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function formatCredits(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v >= 1000) return v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (v >= 10) return Number(v.toFixed(2)).toString();
  if (v >= 1) return Number(v.toFixed(3)).toString();
  return Number(v.toFixed(4)).toString();
}

function emptyAccount(keyHint = "") {
  const now = new Date();
  return {
    keyHint,
    workspaceId: "",
    totalCredits: 0,
    todayCredits: 0,
    todayDate: localDateKey(now),
    monthCredits: 0,
    monthKey: localMonthKey(now),
    totalRuns: 0,
    todayRuns: 0,
    unmeteredRuns: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCachedTokens: 0,
    byModel: {},
    firstSeenAt: now.toISOString(),
    lastUsedAt: null,
    resetAt: null,
  };
}

function normalizeAccount(raw, now = new Date()) {
  const base = emptyAccount(typeof raw?.keyHint === "string" ? raw.keyHint : "");
  if (!raw || typeof raw !== "object") return base;
  const today = localDateKey(now);
  const month = localMonthKey(now);
  const sameDay = raw.todayDate === today;
  const sameMonth = raw.monthKey === month;

  const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  const int = (v) => Math.floor(num(v));

  const byModel = {};
  if (raw.byModel && typeof raw.byModel === "object" && !Array.isArray(raw.byModel)) {
    for (const [modelId, m] of Object.entries(raw.byModel)) {
      if (!m || typeof m !== "object") continue;
      byModel[modelId] = {
        credits: num(m.credits),
        runs: int(m.runs),
        unmeteredRuns: int(m.unmeteredRuns),
        inputTokens: int(m.inputTokens),
        outputTokens: int(m.outputTokens),
        cachedTokens: int(m.cachedTokens),
      };
    }
  }

  return {
    keyHint: typeof raw.keyHint === "string" ? raw.keyHint : "",
    workspaceId: typeof raw.workspaceId === "string" ? raw.workspaceId : "",
    totalCredits: num(raw.totalCredits),
    todayCredits: sameDay ? num(raw.todayCredits) : 0,
    todayDate: today,
    monthCredits: sameMonth ? num(raw.monthCredits) : 0,
    monthKey: month,
    totalRuns: int(raw.totalRuns),
    todayRuns: sameDay ? int(raw.todayRuns) : 0,
    unmeteredRuns: int(raw.unmeteredRuns),
    totalInputTokens: int(raw.totalInputTokens),
    totalOutputTokens: int(raw.totalOutputTokens),
    totalCachedTokens: int(raw.totalCachedTokens),
    byModel,
    firstSeenAt: typeof raw.firstSeenAt === "string" ? raw.firstSeenAt : base.firstSeenAt,
    lastUsedAt: typeof raw.lastUsedAt === "string" ? raw.lastUsedAt : null,
    resetAt: typeof raw.resetAt === "string" ? raw.resetAt : null,
  };
}

export class PascalCreditLedger {
  constructor(storagePath = "", log = () => {}) {
    this.storagePath = typeof storagePath === "string" ? storagePath.trim() : "";
    this.log = log;
    this.accounts = new Map();
    this.threads = new Map();
    this._loaded = false;
    this.load();
  }

  load() {
    this._loaded = true;
    if (!this.storagePath) return;
    try {
      if (!fs.existsSync(this.storagePath)) return;
      const rawText = fs.readFileSync(this.storagePath, "utf8");
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== "object") return;
      const now = new Date();
      if (parsed.accounts && typeof parsed.accounts === "object") {
        for (const [k, v] of Object.entries(parsed.accounts)) {
          if (typeof k === "string" && k) {
            this.accounts.set(k, normalizeAccount(v, now));
          }
        }
      }
      if (parsed.threads && typeof parsed.threads === "object") {
        for (const [k, v] of Object.entries(parsed.threads)) {
          if (typeof k === "string" && k && v && typeof v === "object" && typeof v.lastResponseId === "string") {
            this.threads.set(k, v);
          }
        }
      }
    } catch (err) {
      this.log?.("warn", "Failed to load Pascal credit ledger", { error: err?.message || String(err) });
    }
  }

  save() {
    if (!this.storagePath) return;
    try {
      const dir = path.dirname(this.storagePath);
      fs.mkdirSync(dir, { recursive: true });
      const payload = {
        version: LEDGER_VERSION,
        updatedAt: new Date().toISOString(),
        accounts: Object.fromEntries(this.accounts.entries()),
        threads: Object.fromEntries(this.threads.entries()),
      };
      const tmpPath = `${this.storagePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmpPath, this.storagePath);
    } catch (err) {
      this.log?.("warn", "Failed to save Pascal credit ledger", { error: err?.message || String(err) });
    }
  }

  getAccount(apiKeyHash, now = new Date()) {
    const existing = this.accounts.get(apiKeyHash);
    if (!existing) return normalizeAccount(null, now);
    const normalized = normalizeAccount(existing, now);
    this.accounts.set(apiKeyHash, normalized);
    return normalized;
  }

  recordRun(apiKeyHash, entry = {}, now = new Date()) {
    if (!apiKeyHash) return null;
    const acct = this.getAccount(apiKeyHash, now);
    const {
      keyHint = "",
      workspaceId = "",
      model = "unknown",
      credits = null,
      inputTokens = 0,
      outputTokens = 0,
      cachedTokens = 0,
      countRun = true,
    } = entry;

    if (keyHint && !acct.keyHint) acct.keyHint = keyHint;
    if (workspaceId) acct.workspaceId = workspaceId;

    const hasCredits = typeof credits === "number" && Number.isFinite(credits) && credits >= 0;
    const safeCredits = hasCredits ? credits : 0;
    const safeIn = Number.isFinite(inputTokens) && inputTokens > 0 ? Math.floor(inputTokens) : 0;
    const safeOut = Number.isFinite(outputTokens) && outputTokens > 0 ? Math.floor(outputTokens) : 0;
    const safeCached = Number.isFinite(cachedTokens) && cachedTokens > 0 ? Math.floor(cachedTokens) : 0;

    if (hasCredits) {
      acct.totalCredits += safeCredits;
      acct.todayCredits += safeCredits;
      acct.monthCredits += safeCredits;
    } else if (countRun) {
      acct.unmeteredRuns += 1;
    }

    if (countRun) {
      acct.totalRuns += 1;
      acct.todayRuns += 1;
    }
    acct.totalInputTokens += safeIn;
    acct.totalOutputTokens += safeOut;
    acct.totalCachedTokens += safeCached;
    acct.lastUsedAt = now.toISOString();

    const mKey = String(model || "unknown");
    const mStats = acct.byModel[mKey] || {
      credits: 0,
      runs: 0,
      unmeteredRuns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
    };
    if (hasCredits) {
      mStats.credits += safeCredits;
    } else if (countRun) {
      mStats.unmeteredRuns += 1;
    }
    if (countRun) mStats.runs += 1;
    mStats.inputTokens += safeIn;
    mStats.outputTokens += safeOut;
    mStats.cachedTokens += safeCached;
    acct.byModel[mKey] = mStats;

    this.accounts.set(apiKeyHash, acct);
    this.save();
    return acct;
  }

  resetAccount(apiKeyHash, keyHint = "", now = new Date()) {
    if (!apiKeyHash) return null;
    const prev = this.accounts.get(apiKeyHash);
    const fresh = emptyAccount(keyHint || prev?.keyHint || "");
    fresh.workspaceId = prev?.workspaceId || "";
    fresh.resetAt = now.toISOString();
    this.accounts.set(apiKeyHash, fresh);
    this.save();
    return fresh;
  }

  getThread(threadKey) {
    return this.threads.get(threadKey);
  }

  setThread(threadKey, value) {
    if (!threadKey || !value) return;
    this.threads.delete(threadKey);
    this.threads.set(threadKey, { ...value, updatedAt: Date.now() });
    while (this.threads.size > MAX_PERSISTED_THREADS) {
      const oldestKey = this.threads.keys().next().value;
      this.threads.delete(oldestKey);
    }
    this.save();
  }

  deleteThread(threadKey) {
    if (!threadKey) return;
    if (this.threads.delete(threadKey)) {
      this.save();
    }
  }
}
