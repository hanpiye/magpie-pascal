import { PLUGIN_VERSION } from "./models.mjs";
import {
  extractWorkspaceProjectInfo,
  findLatestGenerationScene,
  randomHex,
  sha256,
} from "./protocol.mjs";

function awaitWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function makeScopedTimeoutSignal(ms = 30000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  timer.unref?.();
  return {
    signal: ac.signal,
    cleanup() {
      clearTimeout(timer);
    },
  };
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function extractWorkspaceIdFromScene(scene) {
  if (!scene || typeof scene !== "object") return "";
  if (scene.organizationId) return `organization:${scene.organizationId}`;
  if (scene.ownerId) return `personal:${scene.ownerId}`;
  return "";
}

export function parseMcpRpcPayload(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {}
  let lastJson = null;
  for (const line of trimmed.split("\n")) {
    const clean = line.replace(/\r$/, "");
    if (clean.startsWith("data:")) {
      const d = clean.slice(5).trim();
      if (!d || d === "[DONE]") continue;
      try {
        lastJson = JSON.parse(d);
      } catch {}
    }
  }
  return lastJson;
}

export function makePascalHttpError(status, message, code = "") {
  const err = new Error(message);
  err.httpStatus = status;
  err.pascalCode = code;
  return err;
}

export async function listPascalScenes(origin, apiKey, signal, upstreamFetch = globalThis.fetch) {
  const resp = await upstreamFetch(`${origin}/api/scenes?limit=500`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    throw makePascalHttpError(
      resp.status,
      `Failed to resolve Pascal scenes (HTTP ${resp.status})${text ? `: ${text.slice(0, 200)}` : ""}`,
    );
  }
  const data = await resp.json();
  return Array.isArray(data?.scenes) ? data.scenes : [];
}

export async function createPascalProject(origin, apiKey, projectName, signal, upstreamFetch = globalThis.fetch) {
  const mcpUrl = `${origin}/api/mcp`;
  const baseHeaders = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };

  const initResp = await upstreamFetch(mcpUrl, {
    method: "POST",
    headers: baseHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "magpie-pascal", version: PLUGIN_VERSION },
      },
    }),
    signal,
  });
  if (!initResp.ok) {
    const t = await initResp.text().catch(() => "");
    throw makePascalHttpError(
      initResp.status,
      `Pascal project creation init failed (HTTP ${initResp.status}): ${t.slice(0, 200)}`,
    );
  }
  const sessionId = initResp.headers.get("mcp-session-id") || "";
  await initResp.text().catch(() => "");

  const sessionHeaders = {
    ...baseHeaders,
    ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
  };

  await upstreamFetch(mcpUrl, {
    method: "POST",
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/initialized",
      params: {},
    }),
    signal,
  })
    .then((r) => r.text().catch(() => ""))
    .catch(() => {});

  const callResp = await upstreamFetch(mcpUrl, {
    method: "POST",
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "create_project",
        arguments: {
          name: projectName,
          isPrivate: true,
        },
      },
    }),
    signal,
  });
  const callText = await callResp.text().catch(() => "");
  if (!callResp.ok) {
    throw makePascalHttpError(
      callResp.status,
      `Pascal create_project failed (HTTP ${callResp.status}): ${callText.slice(0, 250)}`,
    );
  }

  const rpc = parseMcpRpcPayload(callText);
  if (rpc?.error) {
    throw new Error(`Pascal create_project RPC error: ${rpc.error.message || JSON.stringify(rpc.error)}`);
  }
  if (rpc?.result?.isError) {
    const msg = rpc.result?.content?.[0]?.text || JSON.stringify(rpc.result);
    throw new Error(`Pascal create_project returned error: ${String(msg).slice(0, 250)}`);
  }

  let projectId =
    rpc?.result?.structuredContent?.id ||
    rpc?.result?.structuredContent?.projectId ||
    "";
  if (!projectId && Array.isArray(rpc?.result?.content)) {
    for (const part of rpc.result.content) {
      if (typeof part?.text !== "string") continue;
      try {
        const parsed = JSON.parse(part.text);
        const found = parsed?.id || parsed?.projectId || parsed?.project?.id || "";
        if (found) {
          projectId = found;
          break;
        }
      } catch {}
      const m = part.text.match(/\b(project_[A-Za-z0-9]+)\b/);
      if (m) {
        projectId = m[1];
        break;
      }
    }
  }
  return projectId;
}

export async function uploadPascalContextAsset(
  origin,
  apiKey,
  projectId,
  textContent,
  signal,
  upstreamFetch = globalThis.fetch,
) {
  const buf = Buffer.from(textContent, "utf8");
  const fileName = `pascal2cc-ctx-${Date.now().toString(36)}-${randomHex(4)}.txt`;

  const prepResp = await upstreamFetch(
    `${origin}/api/projects/${encodeURIComponent(projectId)}/files/uploads`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: fileName,
        mimeType: "text/plain",
        size: buf.length,
        type: "document",
      }),
      signal,
    },
  );
  if (!prepResp.ok) {
    const errText = await prepResp.text().catch(() => "");
    throw new Error(`Prepare asset upload failed (HTTP ${prepResp.status}): ${errText.slice(0, 200)}`);
  }
  const prep = await prepResp.json();
  if (!prep?.id || !prep?.signedUrl || !prep?.storageKey) {
    throw new Error("Prepare asset upload missing id/signedUrl/storageKey");
  }

  const putResp = await upstreamFetch(prep.signedUrl, {
    method: "PUT",
    headers: { "Content-Type": "text/plain" },
    body: buf,
    signal,
  });
  if (!putResp.ok) {
    const errText = await putResp.text().catch(() => "");
    throw new Error(`Upload asset bytes failed (HTTP ${putResp.status}): ${errText.slice(0, 200)}`);
  }

  const regResp = await upstreamFetch(
    `${origin}/api/projects/${encodeURIComponent(projectId)}/files/uploads`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: prep.id,
        storageKey: prep.storageKey,
        name: fileName,
        mimeType: "text/plain",
        size: buf.length,
        type: "document",
      }),
      signal,
    },
  );
  if (!regResp.ok) {
    const errText = await regResp.text().catch(() => "");
    throw new Error(`Register asset upload failed (HTTP ${regResp.status}): ${errText.slice(0, 200)}`);
  }

  return { id: prep.id, name: fileName, bytes: buf.length };
}

export async function deletePascalContextAsset(
  origin,
  apiKey,
  projectId,
  assetId,
  log,
  upstreamFetch = globalThis.fetch,
) {
  if (!assetId || !projectId) return;
  try {
    await upstreamFetch(
      `${origin}/api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(assetId)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${apiKey}` },
      },
    );
  } catch (err) {
    log?.("warn", "Failed to delete temp Pascal context asset", { assetId, error: err.message });
  }
}

export async function updateAutomationSpec(
  origin,
  apiKey,
  workspaceId,
  autoId,
  revision,
  spec,
  signal,
  upstreamFetch = globalThis.fetch,
) {
  const resp = await upstreamFetch(`${origin}/api/workspace/automations`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      workspaceId,
      command: {
        action: "update",
        id: autoId,
        revision,
        specification: spec,
      },
    }),
    signal,
  });
  const text = await resp.text().catch(() => "");
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { ok: resp.ok, status: resp.status, json, text };
}

export async function cancelPascalResponse(
  origin,
  apiKey,
  projectId,
  responseId,
  log,
  upstreamFetch = globalThis.fetch,
) {
  if (!responseId) return false;
  try {
    const resp = await upstreamFetch(`${origin}/api/v1/responses/${encodeURIComponent(responseId)}/cancel`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(projectId ? { "X-Pascal-Project": projectId } : {}),
      },
    });
    log?.("info", "Cancelled in-flight Pascal response", { responseId, status: resp.status });
    return resp.ok;
  } catch (err) {
    log?.("warn", "Failed to cancel Pascal response", { responseId, error: err.message });
    return false;
  }
}

export async function cancelPascalRun(
  origin,
  apiKey,
  workspaceId,
  runId,
  responseId,
  projectId,
  log,
  upstreamFetch = globalThis.fetch,
) {
  if (!runId && !responseId) return;
  let resolvedResponseId = responseId;
  if (runId) {
    try {
      const resp = await upstreamFetch(`${origin}/api/workspace/automations`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          workspaceId,
          command: { action: "cancel", id: runId },
        }),
      });
      log?.("info", "Cancelled in-flight Pascal run", { runId, status: resp.status });
    } catch (err) {
      log?.("warn", "Failed to cancel Pascal run", { runId, error: err.message });
    }
    if (!resolvedResponseId) {
      try {
        const pollResp = await upstreamFetch(
          `${origin}/api/project-runs/${encodeURIComponent(runId)}`,
          { headers: { Authorization: `Bearer ${apiKey}` } },
        );
        if (pollResp.ok) {
          const pollData = await pollResp.json().catch(() => null);
          resolvedResponseId = pollData?.run?.responseId || pollData?.responseId || null;
        }
      } catch {}
    }
  }
  if (resolvedResponseId) {
    await cancelPascalResponse(origin, apiKey, projectId, resolvedResponseId, log, upstreamFetch);
  }
}

export class PascalRuntimeState {
  constructor(log = () => {}, ledger = null) {
    this.log = log;
    this.ledger = ledger;
    // key: `${origin}|${apiKeyHash}` -> { projectId, workspaceId }
    this.accountDefaultsCache = new Map();
    // key: `${origin}|${apiKeyHash}|${workspaceId}|${projectId}|${kind}|${modelId}|${effort}|${slot}` -> { id, revision, instrHash }
    this.automationCache = new Map();
    // key: same as automationCache -> Promise<string>
    this.automationEnsureInFlight = new Map();
    // key: `${origin}|${apiKeyHash}|${workspaceId}|${projectId}|${kind}|${modelId}|${effort}` -> slot (1..maxSlots)
    this.activeSlotMap = new Map();
    // key: `${origin}|${apiKeyHash}|${projectId}|${modelId}|${sessionKey}` -> { lastResponseId, lastMsgCount, prevUserCount, prevUserHash, instructions, toolsHash }
    this.responsesThreadCache = new Map();
    if (ledger?.threads) {
      for (const [k, v] of ledger.threads.entries()) {
        this.responsesThreadCache.set(k, v);
      }
    }
    // key: `${origin}|${apiKeyHash}|${workspacePath}` -> entry
    this.workspaceProjectCache = new Map();
    // key: `${origin}|${apiKeyHash}|${baseProjectName}` -> Promise<entry>
    this.workspaceProjectInFlight = new Map();
    // key: `${origin}|${apiKeyHash}|${projectId}` -> { turns, lastInputTokens, sessionFps }
    this.projectStatsMap = new Map();
    // key: `${origin}|${apiKeyHash}|${workspacePath}|${sessionKey}` -> entry
    this.sessionProjectPinMap = new Map();
    // key: `${origin}|${apiKeyHash}|rotate|${workspacePath}|${sessionKey}` -> Promise<entry>
    this.projectRotationInFlight = new Map();
    // Active tasks for graceful shutdown cancellation
    this.inFlightTasks = new Set();
  }

  getAccountDefaults(origin, apiKeyHash, fallback = {}) {
    const key = `${origin}|${apiKeyHash}`;
    let entry = this.accountDefaultsCache.get(key);
    if (!entry) {
      entry = {
        projectId: fallback.projectId || "",
        workspaceId: fallback.workspaceId || "",
      };
      this.accountDefaultsCache.set(key, entry);
    } else {
      if (!entry.projectId && fallback.projectId) entry.projectId = fallback.projectId;
      if (!entry.workspaceId && fallback.workspaceId) entry.workspaceId = fallback.workspaceId;
    }
    return entry;
  }

  recordProjectTurnStats(origin, apiKeyHash, projectId, sessionKey, inputTokens) {
    if (!projectId) return;
    const key = `${origin}|${apiKeyHash}|${projectId}`;
    let stats = this.projectStatsMap.get(key);
    if (!stats) {
      stats = { turns: 0, lastInputTokens: 0, sessionFps: new Set() };
      this.projectStatsMap.set(key, stats);
    }
    stats.turns += 1;
    if (Number.isFinite(inputTokens) && inputTokens > 0) {
      stats.lastInputTokens = inputTokens;
    }
    if (sessionKey) {
      stats.sessionFps.add(sessionKey);
      if (stats.sessionFps.size > 64) {
        const oldest = stats.sessionFps.values().next().value;
        stats.sessionFps.delete(oldest);
      }
    }
  }

  getProjectTurnStats(origin, apiKeyHash, projectId) {
    if (!projectId) return undefined;
    return this.projectStatsMap.get(`${origin}|${apiKeyHash}|${projectId}`);
  }

  evictProjectFromWorkspaceCache(origin, apiKeyHash, projectId) {
    if (!projectId) return;
    const prefix = `${origin}|${apiKeyHash}|`;
    const defaults = this.accountDefaultsCache.get(`${origin}|${apiKeyHash}`);
    if (defaults?.projectId === projectId) {
      defaults.projectId = "";
    }
    for (const [k, v] of this.workspaceProjectCache.entries()) {
      if (k.startsWith(prefix) && v?.projectId === projectId) {
        this.workspaceProjectCache.delete(k);
      }
    }
    for (const [k, v] of this.sessionProjectPinMap.entries()) {
      if (k.startsWith(prefix) && v?.projectId === projectId) {
        this.sessionProjectPinMap.delete(k);
      }
    }
    this.projectStatsMap.delete(`${prefix}${projectId}`);
  }

  evictSavedAutomation({ origin, apiKey, workspaceId, projectId, kind, modelId, effort, slot }) {
    const eff = effort || "medium";
    const apiKeyHash = sha256(apiKey);
    const cacheKey = `${origin}|${apiKeyHash}|${workspaceId}|${projectId}|${kind}|${modelId}|${eff}|${slot}`;
    this.automationCache.delete(cacheKey);
  }

  async rotateWorkspaceProject(
    origin,
    apiKey,
    apiKeyHash,
    currentEntry,
    sessionKey,
    reason,
    signal,
    upstreamFetch = globalThis.fetch,
  ) {
    const rotKey = `${origin}|${apiKeyHash}|rotate|${currentEntry.workspacePath}|${sessionKey}`;
    let pending = this.projectRotationInFlight.get(rotKey);
    if (!pending) {
      const defaults = this.getAccountDefaults(origin, apiKeyHash);
      const scoped = makeScopedTimeoutSignal(30000);
      pending = (async () => {
        try {
          const scenes = await listPascalScenes(origin, apiKey, scoped.signal, upstreamFetch);
          const latest = findLatestGenerationScene(scenes, currentEntry.baseProjectName);
          const nextGen = Math.max(currentEntry.generation || 1, latest?.generation || 1) + 1;
          const nextName = `${currentEntry.baseProjectName}-r${nextGen}`.slice(0, 180);

          let newProjectId = await createPascalProject(origin, apiKey, nextName, scoped.signal, upstreamFetch);
          let resolvedWs = currentEntry.workspaceId || defaults.workspaceId;
          if (!newProjectId || !resolvedWs) {
            const refreshed = await listPascalScenes(origin, apiKey, scoped.signal, upstreamFetch);
            const created = refreshed.find(
              (s) =>
                (newProjectId && (s.id || s.projectId) === newProjectId) ||
                (typeof s?.name === "string" && s.name.trim() === nextName),
            );
            if (!newProjectId && created) newProjectId = created.id || created.projectId || "";
            if (!resolvedWs) resolvedWs = extractWorkspaceIdFromScene(created || refreshed[0]);
            if (resolvedWs && !defaults.workspaceId) defaults.workspaceId = resolvedWs;
          }
          if (!newProjectId) {
            throw new Error(`create_project returned no projectId for ${nextName}`);
          }

          const nextEntry = {
            projectId: newProjectId,
            projectName: nextName,
            baseProjectName: currentEntry.baseProjectName,
            generation: nextGen,
            workspaceId: resolvedWs,
            workspacePath: currentEntry.workspacePath,
            isExplicitHeader: false,
          };
          const wsCacheKey = `${origin}|${apiKeyHash}|${currentEntry.workspacePath}`;
          this.workspaceProjectCache.set(wsCacheKey, nextEntry);
          this.log("info", "Rotated Pascal project to fresh thread", {
            reason,
            oldProjectId: currentEntry.projectId,
            oldProjectName: currentEntry.projectName,
            newProjectId,
            newProjectName: nextName,
            generation: nextGen,
          });
          return nextEntry;
        } catch (err) {
          this.log("warn", "Failed to rotate Pascal project; keeping current project", {
            reason,
            projectName: currentEntry.projectName,
            error: err.message,
          });
          return currentEntry;
        }
      })().finally(() => {
        scoped.cleanup();
        this.projectRotationInFlight.delete(rotKey);
      });
      this.projectRotationInFlight.set(rotKey, pending);
    }
    return awaitWithAbort(pending, signal);
  }

  async resolveProjectAndWorkspace({
    origin,
    apiKey,
    headers,
    body = null,
    accountDefaults = {},
    settings = {},
    fallbackWorkDir = "",
    signal,
    upstreamFetch = globalThis.fetch,
  }) {
    const apiKeyHash = sha256(apiKey);
    const defaults = this.getAccountDefaults(origin, apiKeyHash, accountDefaults);
    const hdrProject = String(headers?.get("x-pascal-project") || "").trim();
    const hdrWorkspace = String(headers?.get("x-pascal-workspace") || "").trim();

    let workspaceId = hdrWorkspace || accountDefaults.workspaceId || defaults.workspaceId;

    // 1. Explicit X-Pascal-Project header always takes top precedence
    if (hdrProject) {
      if (!workspaceId) {
        const scenes = await listPascalScenes(origin, apiKey, signal, upstreamFetch);
        const matched = scenes.find((s) => (s.id || s.projectId) === hdrProject) || scenes[0];
        workspaceId = extractWorkspaceIdFromScene(matched);
        if (workspaceId) defaults.workspaceId = workspaceId;
      }
      if (!workspaceId) {
        throw makePascalHttpError(
          400,
          "Could not resolve Pascal workspaceId; pass X-Pascal-Workspace or create a project first.",
        );
      }
      return {
        projectId: hdrProject,
        workspaceId,
        projectName: null,
        baseProjectName: null,
        workspacePath: null,
        generation: 1,
        isExplicitHeader: true,
      };
    }

    // 2. Automatic per-workspace Pascal project lookup/creation
    const autoProjectPerWorkspace = settings.autoProjectPerWorkspace !== false;
    const autoProjectPrefix = settings.autoProjectPrefix || "cc:";
    if (autoProjectPerWorkspace && (body || fallbackWorkDir)) {
      const wsInfo = extractWorkspaceProjectInfo(body, autoProjectPrefix, fallbackWorkDir);
      if (wsInfo) {
        const wsCacheKey = `${origin}|${apiKeyHash}|${wsInfo.workspacePath}`;
        const cached = this.workspaceProjectCache.get(wsCacheKey);
        if (cached?.projectId && (workspaceId || cached.workspaceId)) {
          return {
            ...cached,
            workspaceId: workspaceId || cached.workspaceId,
            isExplicitHeader: false,
          };
        }

        const inFlightKey = `${origin}|${apiKeyHash}|${wsInfo.projectName}`;
        let pending = this.workspaceProjectInFlight.get(inFlightKey);
        if (!pending) {
          const scoped = makeScopedTimeoutSignal(30000);
          pending = (async () => {
            const scenes = await listPascalScenes(origin, apiKey, scoped.signal, upstreamFetch);
            if (!defaults.projectId && scenes[0]) {
              defaults.projectId = scenes[0].id || scenes[0].projectId || "";
            }
            let resolvedWs = workspaceId || extractWorkspaceIdFromScene(scenes[0]);
            if (resolvedWs && !defaults.workspaceId) defaults.workspaceId = resolvedWs;

            const latestExisting = findLatestGenerationScene(scenes, wsInfo.projectName);
            if (latestExisting?.scene) {
              const existing = latestExisting.scene;
              const pid = existing.id || existing.projectId || "";
              const ws = resolvedWs || extractWorkspaceIdFromScene(existing);
              if (ws && !defaults.workspaceId) defaults.workspaceId = ws;
              if (pid) {
                this.log("info", "Matched existing Pascal project for workspace", {
                  projectName: latestExisting.projectName,
                  projectId: pid,
                  generation: latestExisting.generation,
                });
                const entry = {
                  projectId: pid,
                  projectName: latestExisting.projectName,
                  baseProjectName: wsInfo.projectName,
                  generation: latestExisting.generation,
                  workspaceId: ws,
                  workspacePath: wsInfo.workspacePath,
                  isExplicitHeader: false,
                };
                this.workspaceProjectCache.set(wsCacheKey, entry);
                return entry;
              }
            }

            try {
              let newProjectId = await createPascalProject(
                origin,
                apiKey,
                wsInfo.projectName,
                scoped.signal,
                upstreamFetch,
              );
              if (!newProjectId || !resolvedWs) {
                const refreshed = await listPascalScenes(origin, apiKey, scoped.signal, upstreamFetch);
                const created = refreshed.find(
                  (s) =>
                    (newProjectId && (s.id || s.projectId) === newProjectId) ||
                    (typeof s?.name === "string" && s.name.trim() === wsInfo.projectName),
                );
                if (!newProjectId && created) newProjectId = created.id || created.projectId || "";
                if (!resolvedWs) resolvedWs = extractWorkspaceIdFromScene(created || refreshed[0]);
                if (resolvedWs && !defaults.workspaceId) defaults.workspaceId = resolvedWs;
              }
              if (newProjectId) {
                this.log("info", "Auto-created Pascal project for workspace", {
                  projectName: wsInfo.projectName,
                  projectId: newProjectId,
                });
                const entry = {
                  projectId: newProjectId,
                  projectName: wsInfo.projectName,
                  baseProjectName: wsInfo.projectName,
                  generation: 1,
                  workspaceId: resolvedWs,
                  workspacePath: wsInfo.workspacePath,
                  isExplicitHeader: false,
                };
                this.workspaceProjectCache.set(wsCacheKey, entry);
                return entry;
              }
            } catch (createErr) {
              this.log("warn", "Auto-creating Pascal project for workspace failed; falling back to default project", {
                projectName: wsInfo.projectName,
                error: createErr.message,
              });
            }
            return null;
          })().finally(() => {
            scoped.cleanup();
            this.workspaceProjectInFlight.delete(inFlightKey);
          });
          this.workspaceProjectInFlight.set(inFlightKey, pending);
        }

        const resolved = await awaitWithAbort(pending, signal);
        if (resolved?.projectId && (workspaceId || resolved.workspaceId)) {
          this.workspaceProjectCache.set(wsCacheKey, resolved);
          return {
            ...resolved,
            workspaceId: workspaceId || resolved.workspaceId,
            isExplicitHeader: false,
          };
        }
      }
    }

    // 3. Default project fallback
    let projectId = accountDefaults.projectId || defaults.projectId;
    if (projectId && workspaceId) {
      return {
        projectId,
        workspaceId,
        projectName: null,
        baseProjectName: null,
        workspacePath: null,
        generation: 1,
        isExplicitHeader: false,
      };
    }

    const scenes = await listPascalScenes(origin, apiKey, signal, upstreamFetch);
    const first = scenes[0];
    if (!projectId) {
      projectId = first?.id || first?.projectId || "";
      if (projectId) defaults.projectId = projectId;
    }
    if (!workspaceId) {
      workspaceId = extractWorkspaceIdFromScene(first);
      if (workspaceId) defaults.workspaceId = workspaceId;
    }
    if (!projectId || !workspaceId) {
      throw makePascalHttpError(
        400,
        "Could not resolve Pascal projectId/workspaceId; create a project at https://editor.pascal.app first.",
      );
    }
    return {
      projectId,
      workspaceId,
      projectName: null,
      baseProjectName: null,
      workspacePath: null,
      generation: 1,
      isExplicitHeader: false,
    };
  }

  async ensureSavedAutomation({
    origin,
    apiKey,
    workspaceId,
    projectId,
    kind,
    modelId,
    effort,
    slot,
    instructions,
    maxCredits,
    maxDurationSec,
    signal,
    upstreamFetch = globalThis.fetch,
  }) {
    const eff = effort || "medium";
    const apiKeyHash = sha256(apiKey);
    const instrHash = sha256(`${instructions}|${maxCredits}|${maxDurationSec}`);
    const cacheKey = `${origin}|${apiKeyHash}|${workspaceId}|${projectId}|${kind}|${modelId}|${eff}|${slot}`;
    const autoName =
      slot === 1 ? `pascal2cc:${kind}:${modelId}:${eff}` : `pascal2cc:${kind}:${modelId}:${eff}:${slot}`;

    const spec = {
      name: autoName,
      projectId,
      instructions,
      engine: { type: "model", modelId, effort: eff },
      connectionIds: [],
      maxCredits,
      maxDailyCredits: 50000,
      maxRunsPerHour: 60,
      maxDurationSeconds: maxDurationSec,
      enabled: true,
    };

    const cached = this.automationCache.get(cacheKey);
    if (cached && cached.instrHash === instrHash) {
      return cached.id;
    }

    let pending = this.automationEnsureInFlight.get(cacheKey);
    if (pending) {
      await awaitWithAbort(pending, signal);
      const refreshed = this.automationCache.get(cacheKey);
      if (refreshed && refreshed.instrHash === instrHash) {
        return refreshed.id;
      }
    }

    const scoped = makeScopedTimeoutSignal(30000);
    pending = (async () => {
      const curCached = this.automationCache.get(cacheKey);
      if (curCached && curCached.instrHash === instrHash) {
        return curCached.id;
      }

      if (curCached && curCached.id && curCached.revision) {
        const upd = await updateAutomationSpec(
          origin,
          apiKey,
          workspaceId,
          curCached.id,
          curCached.revision,
          spec,
          scoped.signal,
          upstreamFetch,
        );
        if (upd.ok) {
          const newRev = upd.json?.automation?.revision ?? curCached.revision + 1;
          this.automationCache.set(cacheKey, { id: curCached.id, revision: newRev, instrHash });
          this.log("info", "Updated saved automation trusted instructions", {
            autoName,
            id: curCached.id,
            revision: newRev,
          });
          return curCached.id;
        }
      }

      const listResp = await upstreamFetch(
        `${origin}/api/workspace/automations?workspaceId=${encodeURIComponent(workspaceId)}`,
        { headers: { Authorization: `Bearer ${apiKey}` }, signal: scoped.signal },
      );
      if (listResp.ok) {
        const listData = await listResp.json();
        const existing = (listData?.automations || []).find(
          (a) =>
            a?.specification?.name === autoName &&
            a?.specification?.projectId === projectId &&
            a?.specification?.engine?.type === "model" &&
            a?.specification?.engine?.modelId === modelId,
        );
        if (existing?.id) {
          const existingSpec = existing.specification || {};
          const existingHash = sha256(
            `${existingSpec.instructions || ""}|${existingSpec.maxCredits || 0}|${existingSpec.maxDurationSeconds || 0}`,
          );
          const needsUpdate =
            !existingSpec.enabled ||
            (existingSpec.maxRunsPerHour || 0) < 60 ||
            (existingSpec.maxCredits || 0) !== maxCredits ||
            (existingSpec.maxDurationSeconds || 0) !== maxDurationSec ||
            existingHash !== instrHash ||
            (existingSpec.engine?.effort || "medium") !== eff;

          let rev = existing.revision || 1;
          let syncedHash = instrHash;
          if (needsUpdate) {
            const upd = await updateAutomationSpec(
              origin,
              apiKey,
              workspaceId,
              existing.id,
              rev,
              spec,
              scoped.signal,
              upstreamFetch,
            );
            if (upd.ok) {
              rev = upd.json?.automation?.revision ?? rev + 1;
              this.log("info", "Synced saved automation trusted instructions", {
                autoName,
                id: existing.id,
                revision: rev,
              });
            } else {
              syncedHash = existingHash;
              this.log("warn", "Failed updating existing automation", {
                id: existing.id,
                status: upd.status,
                text: upd.text.slice(0, 200),
              });
            }
          }
          this.automationCache.set(cacheKey, { id: existing.id, revision: rev, instrHash: syncedHash });
          return existing.id;
        }
      } else if (listResp.status === 401 || listResp.status === 403) {
        const errText = await listResp.text().catch(() => "");
        throw makePascalHttpError(
          listResp.status,
          `Failed to list saved automations (HTTP ${listResp.status}): ${errText.slice(0, 300)}`,
        );
      } else {
        await listResp.body?.cancel().catch(() => {});
      }

      const createResp = await upstreamFetch(`${origin}/api/workspace/automations`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          workspaceId,
          command: {
            action: "create",
            specification: spec,
          },
        }),
        signal: scoped.signal,
      });

      const createText = await createResp.text().catch(() => "");
      let createJson = null;
      try {
        createJson = JSON.parse(createText);
      } catch {}
      if (!createResp.ok) {
        throw makePascalHttpError(
          createResp.status,
          `Failed to create saved automation ${autoName} (HTTP ${createResp.status}): ${createJson?.message || createText.slice(0, 300)}`,
          createJson?.code || createJson?.error?.code || "",
        );
      }

      const createdId = createJson?.automation?.id || createJson?.id;
      const createdRev = createJson?.automation?.revision || 1;
      if (!createdId) {
        throw makePascalHttpError(502, `Created automation ${autoName} without id: ${createText.slice(0, 300)}`);
      }
      this.log("info", "Created Pascal saved automation (60 runs/hr)", { autoName, id: createdId, modelId, effort: eff });
      this.automationCache.set(cacheKey, { id: createdId, revision: createdRev, instrHash });
      return createdId;
    })().finally(() => {
      scoped.cleanup();
      this.automationEnsureInFlight.delete(cacheKey);
    });
    this.automationEnsureInFlight.set(cacheKey, pending);
    return awaitWithAbort(pending, signal);
  }

  getCachedThread(threadKey) {
    return this.responsesThreadCache.get(threadKey) ?? this.ledger?.getThread(threadKey);
  }

  setCachedThread(threadKey, value) {
    if (!threadKey || !value) return;
    this.responsesThreadCache.delete(threadKey);
    this.responsesThreadCache.set(threadKey, value);
    while (this.responsesThreadCache.size > 64) {
      const oldestKey = this.responsesThreadCache.keys().next().value;
      this.responsesThreadCache.delete(oldestKey);
    }
    this.ledger?.setThread(threadKey, value);
  }

  deleteCachedThread(threadKey) {
    if (!threadKey) return;
    this.responsesThreadCache.delete(threadKey);
    this.ledger?.deleteThread(threadKey);
  }

  cancelAllInFlight() {
    for (const task of [...this.inFlightTasks]) {
      try {
        task.cancel();
      } catch {}
    }
  }
}
