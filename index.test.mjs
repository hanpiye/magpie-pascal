import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import * as entryMod from "./opencode.mjs";
import { PascalAuthPlugin, _internal } from "./index.mjs";

const __dir = dirname(fileURLToPath(import.meta.url));

function makeSseStream(events) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const ev of events) {
        if (typeof ev === "string") {
          controller.enqueue(encoder.encode(ev));
        } else {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
        }
      }
      controller.close();
    },
  });
}

async function parseAnthropicSse(response) {
  const text = await response.text();
  const events = [];
  for (const chunk of text.split("\n\n")) {
    const lines = chunk.split("\n").filter(Boolean);
    let event = null;
    let data = null;
    for (const line of lines) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      if (line.startsWith("data:")) {
        try {
          data = JSON.parse(line.slice(5).trim());
        } catch {
          data = line.slice(5).trim();
        }
      }
    }
    if (event || data !== null) events.push({ event, data });
  }
  return events;
}

function makeMockMagpie(optionMap = {}) {
  return {
    option(provider, key) {
      assert.equal(provider, "pascal");
      return optionMap[key] === true;
    },
  };
}

test("package.json and opencode.mjs satisfy Magpie / OpenCode 1.x plugin contract", async () => {
  const pkg = JSON.parse(readFileSync(join(__dir, "package.json"), "utf8"));
  assert.equal(pkg.name, "magpie-pascal");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.main, "./opencode.mjs");
  assert.match(pkg.magpie.icon, /^data:image\/svg\+xml;base64,/);
  assert.ok(readFileSync(join(__dir, "LICENSE"), "utf8").includes("MIT License"));

  // OpenCode 1.x requires entry module to export ONLY plugin functions
  const exportedEntries = Object.entries(entryMod);
  assert.ok(exportedEntries.length >= 1);
  for (const [key, val] of exportedEntries) {
    assert.equal(typeof val, "function", `opencode.mjs export ${key} must be a function`);
  }

  const hooks = await entryMod.PascalAuthPlugin({
    client: { app: { log: async () => {} } },
    magpie: makeMockMagpie({
      asset_overflow: true,
      auto_project_per_workspace: true,
      rotate_project_on_compact: true,
      intercept_auto_mode_classifier: true,
      show_all_models: false,
    }),
  });

  const cfg = { provider: {} };
  await hooks.config(cfg);
  const p = cfg.provider.pascal;
  assert.ok(p);
  assert.equal(p.npm, "@ai-sdk/anthropic");
  assert.equal(p.website, "https://editor.pascal.app");
  assert.equal(p.keysUrl, "https://editor.pascal.app/settings");
  assert.equal(Object.keys(p.models).length, 6);
  assert.ok(p.models["claude-opus-5-6"]);
  assert.ok(p.models["claude-opus-5-6-architect-pro"]);

  assert.equal(hooks.auth.provider, "pascal");
  assert.equal(hooks.auth.keysUrl, "https://editor.pascal.app/settings");
  assert.equal(typeof hooks.auth.loader, "function");
  assert.equal(typeof hooks.auth.usage, "function");
  assert.equal(hooks.auth.methods.length, 2);
  assert.equal(hooks.auth.methods[0].type, "api");
  assert.equal(hooks.auth.methods[1].type, "api");
  assert.ok(hooks.auth.methods[1].prompts.some((pr) => pr.type === "password"));
  assert.equal(typeof hooks.auth.methods[1].authorize, "function");

  // show_all_models off -> 6 models
  const modelsOff = await hooks.provider.models(p, { auth: { type: "api", key: "sk_live_test" } });
  assert.equal(Object.keys(modelsOff).length, 6);
  assert.equal(modelsOff["claude-opus-5-6"].api.npm, "@ai-sdk/anthropic");

  // show_all_models on -> 24 models
  const hooksAll = await PascalAuthPlugin({
    magpie: makeMockMagpie({ show_all_models: true }),
  });
  const modelsOn = await hooksAll.provider.models(p, { auth: { type: "api", key: "sk_live_test" } });
  assert.equal(Object.keys(modelsOn).length, _internal.ALL_MODELS.length);
  assert.ok(modelsOn["gpt-6-3-astra"]);
  assert.ok(modelsOn["gemini-4-neon"]);
  assert.ok(modelsOn["architect-medium"]);

  // chat.headers propagates sessionID
  const hdrOut = { headers: {} };
  await hooks["chat.headers"]({ model: { providerID: "pascal" }, sessionID: "sess-123" }, hdrOut);
  assert.equal(hdrOut.headers["x-pascal-session"], "sess-123");
});

test("protocol helpers: effort resolution, workspace extraction, housekeeping, and JSON decision parsing", () => {
  // Effort resolution + x-magpie-effort header precedence
  assert.deepEqual(_internal.resolveTargetEngine("claude-opus-5-6", {}, "max"), {
    mode: "automation",
    modelId: "claude-opus-5-6",
    effort: "xhigh",
  });
  assert.deepEqual(_internal.resolveTargetEngine("claude-haiku-5-5[1m]", {}), {
    mode: "automation",
    modelId: "claude-sonnet-5-6",
    effort: "low",
  });
  assert.deepEqual(_internal.resolveTargetEngine("claude-opus-5-6-architect-pro", {}), {
    mode: "architect",
    modelId: "architect-pro",
  });
  assert.deepEqual(_internal.resolveTargetEngine("deepseek-v4-pro@1m", { output_config: { effort: "high" } }), {
    mode: "automation",
    modelId: "deepseek-v4-pro",
    effort: "high",
  });

  // Workspace extraction from system prompt and fallback x-magpie-work-dir
  const wsFromSys = _internal.extractWorkspaceProjectInfo(
    { system: "Primary working directory: /Users/dev/repos/my-app" },
    "cc:",
  );
  assert.deepEqual(wsFromSys, {
    workspacePath: "/Users/dev/repos/my-app",
    slug: "my-app",
    projectName: "cc:my-app",
  });

  const wsFromWorktree = _internal.extractWorkspaceProjectInfo(
    {},
    "cc:",
    "D:\\Desktop\\my-repo\\.claude\\worktrees\\feat-auth",
  );
  assert.equal(wsFromWorktree.projectName, "cc:my-repo-feat-auth");

  assert.equal(_internal.extractWorkspaceProjectInfo({}, "cc:", "/tmp"), null);
  assert.equal(_internal.extractWorkspaceProjectInfo({}, "cc:", "C:\\Users\\Alice"), null);

  // Housekeeping detection
  assert.deepEqual(
    _internal.detectInternalHousekeeping({
      stream: false,
      system: "Respond with <block>no</block> if allowed.",
      messages: [{ role: "user", content: "<transcript>ls</transcript>" }],
    }),
    { kind: "auto_mode_block_classifier", reply: "<block>no</block>" },
  );
  assert.equal(
    _internal.detectInternalHousekeeping(
      {
        stream: false,
        system: "Respond with <block>no</block> if allowed.",
        messages: [{ role: "user", content: "<transcript>ls</transcript>" }],
      },
      false,
    ),
    null,
  );
  assert.deepEqual(
    _internal.detectInternalHousekeeping({
      stream: false,
      system: "Output <severity>N</severity>.",
      messages: [{ role: "user", content: "check" }],
    }),
    { kind: "auto_mode_severity_classifier", reply: "<severity>0</severity>" },
  );
  assert.equal(
    _internal.detectInternalHousekeeping({
      tools: [{ name: "Bash" }],
      messages: [{ role: "user", content: "[SUGGESTION MODE: Suggest what the user might naturally type next]" }],
    }).kind,
    "prompt_suggestion",
  );

  // Agent output parsing (JSON decision + XML fallback)
  const allowed = new Set(["Read", "Bash"]);
  const toolsOut = _internal.parseAgentOutput(
    '```json\n{"mode":"tools","note":"Inspecting file","calls":[{"name":"Read","input":{"file_path":"a.js"}},{"name":"Unknown","input":{}}]}\n```',
    allowed,
  );
  assert.equal(toolsOut.hasToolUse, true);
  assert.equal(toolsOut.parsedMode, "tools");
  assert.equal(toolsOut.blocks.length, 2);
  assert.equal(toolsOut.blocks[0].type, "text");
  assert.equal(toolsOut.blocks[1].type, "tool_use");
  assert.equal(toolsOut.blocks[1].name, "Read");

  const finalOut = _internal.parseAgentOutput('{"mode":"final","text":"All done!"}', allowed);
  assert.equal(finalOut.hasToolUse, false);
  assert.equal(finalOut.parsedMode, "final");
  assert.equal(finalOut.blocks[0].text, "All done!");

  const xmlOut = _internal.parseAgentOutput(
    'Running test\n<tool_call>{"name":"Bash","input":{"command":"npm test"}}</tool_call>',
    allowed,
  );
  assert.equal(xmlOut.hasToolUse, true);
  assert.equal(xmlOut.blocks[1].name, "Bash");
});

test("count_tokens, connectivity probe, and local housekeeping work via loader.fetch", async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/api/scenes")) {
      return Response.json({ scenes: [{ id: "project_1", ownerId: "user_1", name: "Default" }] });
    }
    if (String(url).includes("/api/workspace/automations")) {
      return Response.json({ automations: [] });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const hooks = await PascalAuthPlugin({}, { _fetch: mockFetch });
  const loaded = await hooks.auth.loader(async () => ({ type: "api", key: "sk_live_abc123456789" }));

  // count_tokens
  const ctRes = await loaded.fetch("https://editor.pascal.app/v1/messages/count_tokens", {
    method: "POST",
    body: JSON.stringify({
      system: "hello world",
      messages: [{ role: "user", content: "12345678" }],
    }),
  });
  assert.equal(ctRes.status, 200);
  const ctData = await ctRes.json();
  assert.ok(ctData.input_tokens >= 1);

  // connectivity probe
  const probeRes = await loaded.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    body: JSON.stringify({
      model: "claude-opus-5-6",
      max_tokens: 1,
      stream: false,
      messages: [{ role: "user", content: "hi" }],
    }),
  });
  assert.equal(probeRes.status, 200);
  const probeData = await probeRes.json();
  assert.equal(probeData.content[0].text, "OK");
  assert.equal(calls.length, 2);

  // housekeeping intercepted locally without hitting Pascal
  const hkRes = await loaded.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    body: JSON.stringify({
      model: "claude-sonnet-5-6",
      stream: true,
      system: "Analyze if this message indicates a new conversation topic",
      messages: [{ role: "user", content: "hello" }],
    }),
  });
  assert.equal(hkRes.status, 200);
  assert.equal(calls.length, 2);
  const sse = await parseAnthropicSse(hkRes);
  const textDelta = sse.find((e) => e.event === "content_block_delta")?.data?.delta?.text;
  assert.deepEqual(JSON.parse(textDelta), { isNewTopic: false, title: null });
});

test("Saved Automation flow: 429 slot rotation, Stage-1 escalation retry, SSE output, and asset overflow cleanup", async () => {
  let triggerCount = 0;
  let pollCount = 0;
  let uploadedAssetId = null;
  let deletedAssetId = null;
  const createdSlots = [];

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || "GET").toUpperCase();

    if (u.includes("/api/scenes")) {
      return Response.json({ scenes: [{ id: "project_ws", ownerId: "user_1", name: "cc:demo" }] });
    }
    if (u.includes("/files/uploads") && method === "POST") {
      uploadedAssetId = "asset_999";
      return Response.json({
        id: uploadedAssetId,
        signedUrl: "https://storage.example/upload/asset_999",
        storageKey: "k/asset_999",
      });
    }
    if (u === "https://storage.example/upload/asset_999" && method === "PUT") {
      return new Response("", { status: 200 });
    }
    if (u.includes("/files/uploads") && method === "PUT") {
      return Response.json({ ok: true });
    }
    if (u.includes("/files/asset_999") && method === "DELETE") {
      deletedAssetId = "asset_999";
      return new Response("", { status: 204 });
    }
    if (u.includes("/api/workspace/automations") && method === "GET") {
      return Response.json({ automations: [] });
    }
    if (u.includes("/api/workspace/automations") && method === "POST") {
      const payload = JSON.parse(init.body);
      if (payload.command.action === "create") {
        createdSlots.push(payload.command.specification.name);
        return Response.json({
          automation: { id: `auto_${createdSlots.length}`, revision: 1 },
        });
      }
      if (payload.command.action === "trigger") {
        triggerCount += 1;
        // First slot returns 429 to verify slot rotation
        if (triggerCount === 1) {
          return Response.json({ message: "hourly automation_limit" }, { status: 429 });
        }
        return Response.json({ runId: `run_${triggerCount}` });
      }
    }
    if (u.includes("/api/project-runs/")) {
      pollCount += 1;
      // Run 2 triggers a Stage-1 3D scene refusal to verify self-healing escalation retry
      if (u.endsWith("run_2")) {
        return Response.json({
          run: {
            id: "run_2",
            status: "completed",
            result: {
              output_text: "I am an architectural scene assistant and cannot access local files.",
              usage: { input_tokens: 4000, output_tokens: 20 },
            },
          },
        });
      }
      // Escalated Run 3 succeeds with a valid JSON tool decision + reasoning
      return Response.json({
        run: {
          id: "run_3",
          responseId: "resp_auto_3",
          status: "completed",
          result: {
            output: [
              { type: "reasoning", summary: [{ text: "Need to read README.md" }] },
              {
                type: "message",
                content: [
                  {
                    text: JSON.stringify({
                      mode: "tools",
                      note: "Reading README.md",
                      calls: [{ name: "Read", input: { file_path: "README.md" } }],
                    }),
                  },
                ],
              },
            ],
            usage: { input_tokens: 25000, output_tokens: 80 },
          },
        },
      });
    }
    throw new Error(`Unexpected request: ${method} ${u}`);
  };

  const hooks = await PascalAuthPlugin(
    {
      magpie: makeMockMagpie({
        asset_overflow: true,
        auto_project_per_workspace: true,
        rotate_project_on_compact: true,
        intercept_auto_mode_classifier: true,
      }),
    },
    { _fetch: mockFetch, pollIntervalMs: 5, pingIntervalMs: 5 },
  );
  const loaded = await hooks.auth.loader(async () => ({ type: "api", key: "sk_live_auto_test_key" }));

  // Send a >35 KB message to force asset overflow upload + cleanup
  const bigPrompt = "Inspect this file:\n" + "x".repeat(36000);
  const res = await loaded.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    headers: {
      "x-magpie-work-dir": encodeURIComponent("/Users/dev/demo"),
      "x-magpie-effort": "max",
    },
    body: JSON.stringify({
      model: "claude-opus-5-6",
      stream: true,
      tools: [{ name: "Read", description: "Read file", input_schema: { properties: { file_path: { type: "string" } }, required: ["file_path"] } }],
      messages: [{ role: "user", content: bigPrompt }],
    }),
  });

  assert.equal(res.status, 200);
  const events = await parseAnthropicSse(res);
  assert.equal(events[0].event, "message_start");
  assert.equal(createdSlots.length, 2);
  assert.equal(createdSlots[0], "pascal2cc:agent:claude-opus-5-6:xhigh");
  assert.equal(createdSlots[1], "pascal2cc:agent:claude-opus-5-6:xhigh:2");
  assert.equal(uploadedAssetId, "asset_999");

  // Allow microtask for fire-and-forget cleanup DELETE
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(deletedAssetId, "asset_999");

  const thinkingDelta = events.find((e) => e.data?.delta?.type === "thinking_delta");
  assert.equal(thinkingDelta.data.delta.thinking, "Need to read README.md");

  const toolStart = events.find((e) => e.data?.content_block?.type === "tool_use");
  assert.equal(toolStart.data.content_block.name, "Read");

  const msgDelta = events.find((e) => e.event === "message_delta");
  assert.equal(msgDelta.data.delta.stop_reason, "tool_use");
  assert.equal(msgDelta.data.usage.input_tokens, 25000);
  assert.equal(msgDelta.data.usage.output_tokens, 80);
  assert.equal(msgDelta.data.usage.magpie_cache_unknown, true);
  assert.ok(pollCount >= 2);
});

test("Architect /api/v1/responses flow: live chat stream, previous_response_id delta, 404 replay, and /compact project rotation", async () => {
  const responseCalls = [];
  let createdProjectName = null;

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || "GET").toUpperCase();

    if (u.includes("/api/scenes")) {
      const scenes = [{ id: "project_cc_app", ownerId: "user_1", name: "cc:app" }];
      if (createdProjectName) {
        scenes.push({ id: "project_cc_app_r2", ownerId: "user_1", name: createdProjectName });
      }
      return Response.json({ scenes });
    }
    if (u.includes("/api/mcp")) {
      const rpc = JSON.parse(init.body);
      if (rpc.method === "initialize") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
          status: 200,
          headers: { "mcp-session-id": "mcp-1" },
        });
      }
      if (rpc.method === "notifications/initialized") {
        return new Response("", { status: 200 });
      }
      if (rpc.method === "tools/call" && rpc.params?.name === "create_project") {
        createdProjectName = rpc.params.arguments.name;
        return Response.json({
          jsonrpc: "2.0",
          id: 2,
          result: { structuredContent: { id: "project_cc_app_r2" } },
        });
      }
    }
    if (u.endsWith("/api/v1/responses") && method === "POST") {
      const body = JSON.parse(init.body);
      const projectHdr = new Headers(init.headers).get("x-pascal-project");
      responseCalls.push({ body, projectHdr });

      // Simulate expired previous_response_id on call #2 -> triggers full replay on call #3
      if (responseCalls.length === 2 && body.previous_response_id === "resp_1") {
        return Response.json(
          { error: { code: "turn_not_found", message: "expired" } },
          { status: 404 },
        );
      }

      const id = `resp_${responseCalls.length}`;
      const stream = makeSseStream([
        { type: "response.created", response: { id } },
        { type: "response.reasoning_summary_text.delta", delta: "Thinking..." },
        { type: "response.output_text.delta", delta: "Hello " },
        { type: "response.output_text.delta", delta: "world!" },
        {
          type: "response.completed",
          response: {
            id,
            status: "completed",
            output_text: "Hello world!",
            usage: {
              input_tokens: 1000,
              output_tokens: 25,
              input_tokens_details: { cached_tokens: 400 },
            },
          },
        },
      ]);
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    throw new Error(`Unexpected request: ${method} ${u}`);
  };

  const hooks = await PascalAuthPlugin(
    {
      magpie: makeMockMagpie({
        auto_project_per_workspace: true,
        rotate_project_on_compact: true,
      }),
    },
    { _fetch: mockFetch, busyRetryMs: 5, transient5xxMs: 5 },
  );
  const loaded = await hooks.auth.loader(async () => ({ type: "api", key: "sk_live_arch_test_key" }));

  // Turn 1 (streaming chat)
  const r1 = await loaded.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    headers: {
      "x-magpie-work-dir": encodeURIComponent("/Users/dev/app"),
      "x-magpie-session": "s1",
    },
    body: JSON.stringify({
      model: "claude-opus-5-6-architect-pro",
      stream: true,
      messages: [{ role: "user", content: "Hi" }],
    }),
  });
  assert.equal(r1.status, 200);
  const ev1 = await parseAnthropicSse(r1);
  const textParts = ev1.filter((e) => e.data?.delta?.type === "text_delta").map((e) => e.data.delta.text).join("");
  assert.equal(textParts, "Hello world!");
  const md1 = ev1.find((e) => e.event === "message_delta");
  // Cached tokens split cleanly out of input_tokens for Anthropic accounting
  assert.equal(md1.data.usage.input_tokens, 600);
  assert.equal(md1.data.usage.cache_read_input_tokens, 400);
  assert.equal(responseCalls[0].projectHdr, "project_cc_app");
  // architect-pro omits pascal_max_credits by default
  assert.equal(responseCalls[0].body.metadata.pascal_max_credits, undefined);

  // Turn 2: should attempt previous_response_id="resp_1", get 404, and automatically replay full context!
  const r2 = await loaded.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    headers: {
      "x-magpie-work-dir": encodeURIComponent("/Users/dev/app"),
      "x-magpie-session": "s1",
    },
    body: JSON.stringify({
      model: "claude-opus-5-6-architect-pro",
      stream: false,
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello world!" },
        { role: "user", content: "Next question" },
      ],
    }),
  });
  assert.equal(r2.status, 200);
  assert.equal(responseCalls[1].body.previous_response_id, "resp_1");
  assert.equal(responseCalls[2].body.previous_response_id, undefined);
  assert.match(responseCalls[2].body.input, /Next question/);

  // Turn 3: Compacted continuation -> rotates to cc:app-r2!
  const r3 = await loaded.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    headers: {
      "x-magpie-work-dir": encodeURIComponent("/Users/dev/app"),
      "x-magpie-session": "s1",
    },
    body: JSON.stringify({
      model: "claude-opus-5-6-architect-high",
      stream: false,
      messages: [
        {
          role: "user",
          content: "This session is being continued from a previous conversation that ran out of context. Summary...",
        },
      ],
    }),
  });
  assert.equal(r3.status, 200);
  assert.equal(createdProjectName, "cc:app-r2");
  assert.equal(responseCalls[3].projectHdr, "project_cc_app_r2");
  // architect-high includes pascal_max_credits
  assert.equal(responseCalls[3].body.metadata.pascal_max_credits, "300");
});

test("multi-account isolation, 401 sign-in expiry header, custom authorize, and auth.usage", async () => {
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const authHdr = new Headers(init.headers).get("authorization") || "";
    if (authHdr === "Bearer sk_live_revoked") {
      return Response.json({ error: { message: "Unauthorized" } }, { status: 401 });
    }
    if (u.includes("/api/scenes")) {
      if (authHdr === "Bearer sk_live_acct_a") {
        return Response.json({ scenes: [{ id: "proj_a", ownerId: "user_a", name: "Proj A" }] });
      }
      if (authHdr === "Bearer sk_live_acct_b") {
        return Response.json({ scenes: [{ id: "proj_b", organizationId: "org_b", name: "Proj B" }] });
      }
    }
    if (u.includes("/api/workspace/automations")) {
      return Response.json({
        automations: [{ specification: { name: "pascal2cc:agent:claude-opus-5-6:medium" } }],
      });
    }
    throw new Error(`Unexpected: ${u} (${authHdr})`);
  };

  const hooks = await PascalAuthPlugin({}, { _fetch: mockFetch });

  // Custom sign-in method verifies key and resolves workspace
  const authRes = await hooks.auth.methods[1].authorize({ apiKey: "sk_live_acct_b" });
  assert.equal(authRes.type, "success");
  assert.equal(authRes.key, "sk_live_acct_b");
  assert.equal(authRes.metadata.email, "organization:org_b");

  // Revoked key fails authorize cleanly
  const badAuth = await hooks.auth.methods[1].authorize({ apiKey: "sk_live_revoked" });
  assert.equal(badAuth.type, "failed");

  // auth.usage reports per-key spent credits & workspace slots without fabricating percentage
  const usageA = await hooks.auth.usage(async () => ({ type: "api", key: "sk_live_acct_a" }));
  assert.equal(usageA.user, "personal:user_a");
  assert.equal(usageA.signIn, "renewed");
  assert.equal(usageA.windows[0].used, undefined);
  const wsWin = usageA.windows.find((w) => w.name === "Workspace");
  assert.ok(wsWin);
  assert.match(wsWin.display, /1 project · 1 active slot/);

  const usageB = await hooks.auth.usage(async () => ({ type: "api", key: "sk_live_acct_b" }));
  assert.equal(usageB.user, "organization:org_b");

  // auth.usage marks expired on 401
  const usageBad = await hooks.auth.usage(async () => ({ type: "api", key: "sk_live_revoked" }));
  assert.equal(usageBad.signIn, "expired");

  // loader.fetch returns 401 + X-Magpie-Sign-In: expired on revoked key
  const loadedBad = await hooks.auth.loader(async () => ({ type: "api", key: "sk_live_revoked" }));
  const errRes = await loadedBad.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    body: JSON.stringify({
      model: "claude-opus-5-6",
      stream: true,
      messages: [{ role: "user", content: "Hello" }],
    }),
  });
  assert.equal(errRes.status, 401);
  assert.equal(errRes.headers.get("x-magpie-sign-in"), "expired");
});

test("aborting a streaming automation run cancels the upstream Pascal run", async () => {
  let cancelledRunId = null;

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || "GET").toUpperCase();
    if (u.includes("/api/scenes")) {
      return Response.json({ scenes: [{ id: "proj_1", ownerId: "user_1", name: "Default" }] });
    }
    if (u.includes("/api/workspace/automations") && method === "GET") {
      return Response.json({ automations: [] });
    }
    if (u.includes("/api/workspace/automations") && method === "POST") {
      const payload = JSON.parse(init.body);
      if (payload.command.action === "create") {
        return Response.json({ automation: { id: "auto_1", revision: 1 } });
      }
      if (payload.command.action === "trigger") {
        return Response.json({ runId: "run_long_1" });
      }
      if (payload.command.action === "cancel") {
        cancelledRunId = payload.command.id;
        return Response.json({ ok: true });
      }
    }
    if (u.includes("/api/project-runs/run_long_1")) {
      return Response.json({ run: { id: "run_long_1", status: "running" } });
    }
    throw new Error(`Unexpected: ${method} ${u}`);
  };

  const hooks = await PascalAuthPlugin({}, { _fetch: mockFetch, pollIntervalMs: 15, pingIntervalMs: 15 });
  const loaded = await hooks.auth.loader(async () => ({ type: "api", key: "sk_live_abort_test" }));

  const ac = new AbortController();
  const res = await loaded.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    signal: ac.signal,
    body: JSON.stringify({
      model: "claude-opus-5-6",
      stream: true,
      messages: [{ role: "user", content: "Long task" }],
    }),
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const first = await reader.read();
  assert.equal(first.done, false);

  ac.abort();
  await reader.cancel().catch(() => {});
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(cancelledRunId, "run_long_1");
});

test("Request object input, ?beta=true query, and Architect 409 retry + agent scene-refusal recovery", async () => {
  let archCalls = 0;
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/api/scenes")) {
      return Response.json({ scenes: [{ id: "proj_arch", ownerId: "u1", name: "Default" }] });
    }
    if (u.endsWith("/api/v1/responses")) {
      archCalls += 1;
      if (archCalls === 1) {
        return Response.json(
          { error: { code: "turn_in_progress", message: "busy", response_id: "resp_prev" } },
          { status: 409 },
        );
      }
      if (archCalls === 2) {
        return new Response(
          makeSseStream([
            { type: "response.created", response: { id: "resp_refusal" } },
            {
              type: "response.completed",
              response: {
                id: "resp_refusal",
                status: "completed",
                output_text: "I cannot access your local repository files here; please use a coding assistant.",
                usage: { input_tokens: 500, output_tokens: 20 },
              },
            },
          ]),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      return new Response(
        makeSseStream([
          { type: "response.created", response: { id: "resp_recovered" } },
          {
            type: "response.completed",
            response: {
              id: "resp_recovered",
              status: "completed",
              output_text: JSON.stringify({
                mode: "tools",
                note: "Checking git status",
                calls: [{ name: "Bash", input: { command: "git status" } }],
              }),
              usage: { input_tokens: 700, output_tokens: 35 },
            },
          },
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    }
    throw new Error(`Unexpected: ${u}`);
  };

  const hooks = await PascalAuthPlugin({}, { _fetch: mockFetch, busyRetryMs: 5, transient5xxMs: 5 });
  const loaded = await hooks.auth.loader(async () => ({ type: "api", key: "sk_live_edge_test" }));

  const reqObj = new Request("https://editor.pascal.app/v1/messages?beta=true", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "architect-high",
      stream: false,
      tools: [{ name: "Bash", description: "Run shell", input_schema: { properties: { command: { type: "string" } }, required: ["command"] } }],
      messages: [{ role: "user", content: "Check git status" }],
    }),
  });

  const res = await loaded.fetch(reqObj);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(archCalls, 3);
  assert.equal(data.stop_reason, "tool_use");
  assert.equal(data.content.find((b) => b.type === "tool_use").name, "Bash");
});

test("extractPascalUsage handles OpenAI, Anthropic, run-level, and unreported cache formats", () => {
  // 1. OpenAI Responses format (input_tokens includes cached_tokens)
  const oai = _internal.extractPascalUsage({
    usage: { input_tokens: 1000, output_tokens: 50, input_tokens_details: { cached_tokens: 400 } },
  });
  assert.equal(oai.cacheReported, true);
  assert.equal(oai.inputTokens, 1000);
  assert.deepEqual(oai.anthropicUsage, {
    input_tokens: 600,
    output_tokens: 50,
    cache_read_input_tokens: 400,
  });

  // 2. OpenAI Responses with hardcoded cached_tokens: 0 -> magpie_cache_unknown: true
  const oaiZero = _internal.extractPascalUsage({
    usage: { input_tokens: 1000, output_tokens: 50, input_tokens_details: { cached_tokens: 0 } },
  });
  assert.equal(oaiZero.cacheReported, false);
  assert.deepEqual(oaiZero.anthropicUsage, {
    input_tokens: 1000,
    output_tokens: 50,
    magpie_cache_unknown: true,
  });

  // 2b. Anthropic format with both cache fields 0 -> magpie_cache_unknown: true
  const anthZero = _internal.extractPascalUsage({
    usage: {
      input_tokens: 1000,
      output_tokens: 50,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  });
  assert.equal(anthZero.cacheReported, false);
  assert.deepEqual(anthZero.anthropicUsage, {
    input_tokens: 1000,
    output_tokens: 50,
    magpie_cache_unknown: true,
  });

  // 3. Anthropic format (input_tokens already excludes cache_read/cache_creation)
  const anth = _internal.extractPascalUsage({
    usage: {
      input_tokens: 500,
      output_tokens: 40,
      cache_read_input_tokens: 12000,
      cache_creation_input_tokens: 300,
    },
  });
  assert.equal(anth.cacheReported, true);
  assert.equal(anth.inputTokens, 12800);
  assert.deepEqual(anth.anthropicUsage, {
    input_tokens: 500,
    output_tokens: 40,
    cache_read_input_tokens: 12000,
    cache_creation_input_tokens: 300,
  });

  // 4. Flat cached_tokens on run.usage fallback
  const flat = _internal.extractPascalUsage(
    { usage: { input_tokens: 2000, output_tokens: 30 } },
    { usage: { cached_tokens: 1500 } },
  );
  assert.equal(flat.cacheReported, true);
  assert.deepEqual(flat.anthropicUsage, {
    input_tokens: 500,
    output_tokens: 30,
    cache_read_input_tokens: 1500,
  });

  // 5. No cache fields reported -> magpie_cache_unknown: true
  const unknown = _internal.extractPascalUsage({ usage: { input_tokens: 32400, output_tokens: 2900 } });
  assert.equal(unknown.cacheReported, false);
  assert.deepEqual(unknown.anthropicUsage, {
    input_tokens: 32400,
    output_tokens: 2900,
    magpie_cache_unknown: true,
  });
});

test("per-key credit ledger tracks each API key separately, persists across reloads, and resets per key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "magpie-pascal-test-"));
  try {
    let runSeq = 0;
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      const method = (init.method || "GET").toUpperCase();
      const authHdr = new Headers(init.headers).get("authorization") || "";
      const isKeyA = authHdr.includes("sk_live_key_alpha");
      if (u.includes("/api/scenes")) {
        return Response.json({
          scenes: [{ id: isKeyA ? "proj_a" : "proj_b", ownerId: isKeyA ? "user_a" : "user_b", name: "Default" }],
        });
      }
      if (u.includes("/api/workspace/automations") && method === "GET") {
        return Response.json({ automations: [] });
      }
      if (u.includes("/api/workspace/automations") && method === "POST") {
        const payload = JSON.parse(init.body);
        if (payload.command.action === "create") {
          return Response.json({ automation: { id: `auto_${isKeyA ? "a" : "b"}`, revision: 1 } });
        }
        if (payload.command.action === "trigger") {
          runSeq += 1;
          return Response.json({ runId: `run_${isKeyA ? "a" : "b"}_${runSeq}` });
        }
      }
      if (u.includes("/api/project-runs/")) {
        // Key A triggers 1 Stage-1 short-circuit (0.25 credits) then succeeds (12.5 credits) -> total 12.75
        if (u.endsWith("run_a_1")) {
          return Response.json({
            run: {
              id: "run_a_1",
              status: "completed",
              credits: 0.25,
              result: {
                output_text: "I cannot access your local files here.",
                usage: { input_tokens: 1500, output_tokens: 12 },
              },
            },
          });
        }
        if (u.endsWith("run_a_2")) {
          return Response.json({
            run: {
              id: "run_a_2",
              status: "completed",
              credits: 12.5,
              result: {
                output_text: JSON.stringify({ mode: "final", text: "Done for A" }),
                usage: { input_tokens: 20000, output_tokens: 100 },
              },
            },
          });
        }
        // Key B succeeds on first try (3.5 credits)
        return Response.json({
          run: {
            id: "run_b_3",
            status: "completed",
            credits: 3.5,
            result: {
              output_text: "Done for B",
              usage: { input_tokens: 5000, output_tokens: 40 },
            },
          },
        });
      }
      throw new Error(`Unexpected: ${method} ${u}`);
    };

    const magpieMock = { ...makeMockMagpie(), cardActions: true };
    const hooks1 = await PascalAuthPlugin({ directory: dir, magpie: magpieMock }, { _fetch: mockFetch, pollIntervalMs: 5 });

    const authA = async () => ({ type: "api", key: "sk_live_key_alpha_1111", metadata: { creditBudget: 100 } });
    const authB = async () => ({ type: "api", key: "sk_live_key_beta_2222" });

    const loaderA = await hooks1.auth.loader(authA);
    const loaderB = await hooks1.auth.loader(authB);

    const resA = await loaderA.fetch("https://editor.pascal.app/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "claude-opus-5-6",
        stream: false,
        tools: [{ name: "Read", description: "Read file", input_schema: { properties: {} } }],
        messages: [{ role: "user", content: "Inspect" }],
      }),
    });
    assert.equal(resA.status, 200);

    const resB = await loaderB.fetch("https://editor.pascal.app/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "claude-sonnet-5-6",
        stream: false,
        messages: [{ role: "user", content: "Hello" }],
      }),
    });
    assert.equal(resB.status, 200);

    // Reload plugin from the same directory to verify persistence on disk
    const hooks2 = await PascalAuthPlugin({ directory: dir, magpie: magpieMock }, { _fetch: mockFetch });
    const usageA = await hooks2.auth.usage(authA);
    const usageB = await hooks2.auth.usage(authB);

    // Key A includes both retry (0.25) + final (12.5) = 12.75 credits and has a budget bar
    const budgetWinA = usageA.windows.find((w) => w.name === "Credit budget");
    assert.ok(budgetWinA);
    assert.equal(budgetWinA.amount, 12.75);
    assert.equal(budgetWinA.limit, 100);
    assert.equal(usageA.balance, "87.25 cr left");
    assert.ok(usageA.actions?.some((a) => a.id === "reset-credits"));

    // Key B is completely isolated: 3.5 credits, no budget bar
    assert.equal(usageB.windows.find((w) => w.name === "Credit budget"), undefined);
    assert.equal(usageB.balance, "3.5 cr used");
    assert.match(usageB.windows.find((w) => w.name === "Total spent").display, /^3\.5 credits · 1 run/);

    // Verify raw API keys are NEVER written to disk
    const diskText = readFileSync(join(dir, "pascal-credits-usage.json"), "utf8");
    assert.equal(diskText.includes("sk_live_key_alpha"), false);
    assert.equal(diskText.includes("sk_live_key_beta"), false);

    // Resetting Key A clears Key A without touching Key B
    const resetRes = await hooks2.auth.action(authA, null, { id: "reset-credits" });
    assert.ok(resetRes.message);
    const usageAAfter = await hooks2.auth.usage(authA);
    const usageBAfter = await hooks2.auth.usage(authB);
    assert.equal(usageAAfter.windows.find((w) => w.name === "Credit budget").amount, 0);
    assert.equal(usageBAfter.balance, "3.5 cr used");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Architect Responses persists previous_response_id across reloads, ignores dynamic <system-reminder>, and pins instructions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "magpie-pascal-thread-"));
  try {
    const sentPayloads = [];
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("/api/scenes")) {
        return Response.json({ scenes: [{ id: "proj_cache", ownerId: "u_cache", name: "Default" }] });
      }
      if (u.endsWith("/api/v1/responses")) {
        const body = JSON.parse(init.body);
        sentPayloads.push(body);
        const turn = sentPayloads.length;
        const id = `resp_cache_${turn}`;
        const cached = turn > 1 ? 800 : 0;
        return new Response(
          makeSseStream([
            { type: "response.created", response: { id } },
            {
              type: "response.completed",
              response: {
                id,
                status: "completed",
                output_text: `Reply ${turn}`,
                usage: {
                  input_tokens: 1000,
                  output_tokens: 20,
                  input_tokens_details: { cached_tokens: cached },
                },
              },
            },
          ]),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      throw new Error(`Unexpected: ${u}`);
    };

    const authFn = async () => ({ type: "api", key: "sk_live_cache_persist_key" });

    // Turn 1 in plugin instance #1
    const hooks1 = await PascalAuthPlugin({ directory: dir }, { _fetch: mockFetch });
    const loader1 = await hooks1.auth.loader(authFn);
    const r1 = await loader1.fetch("https://editor.pascal.app/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "sess-1" },
      body: JSON.stringify({
        model: "claude-opus-5-6-architect-pro",
        stream: false,
        system: "Working directory: /Users/dev/demo\nGit branch: main\nToday's date: 2026-12-28",
        messages: [
          { role: "user", content: "Explain architecture\n<system-reminder>time=10:00</system-reminder>" },
        ],
      }),
    });
    assert.equal(r1.status, 200);
    assert.equal(sentPayloads[0].previous_response_id, undefined);

    // Turn 2 in a FRESH plugin instance #2 (simulates Magpie restart), with:
    // - different x-magpie-session header
    // - mutated <system-reminder> inside Turn 1 user message
    // - changed Git branch / Today's date in system prompt
    const hooks2 = await PascalAuthPlugin({ directory: dir }, { _fetch: mockFetch });
    const loader2 = await hooks2.auth.loader(authFn);
    const r2 = await loader2.fetch("https://editor.pascal.app/v1/messages", {
      method: "POST",
      headers: { "x-magpie-session": "sess-restarted-2" },
      body: JSON.stringify({
        model: "claude-opus-5-6-architect-pro",
        stream: false,
        system: "Working directory: /Users/dev/demo\nGit branch: feat/cache\nToday's date: 2026-12-29",
        messages: [
          { role: "user", content: "Explain architecture\n<system-reminder>time=15:09</system-reminder>" },
          { role: "assistant", content: "Reply 1" },
          { role: "user", content: "Now add caching" },
        ],
      }),
    });
    assert.equal(r2.status, 200);
    const data2 = await r2.json();
    // Reused persisted previous_response_id!
    assert.equal(sentPayloads[1].previous_response_id, "resp_cache_1");
    // Sent ONLY the delta message!
    assert.equal(sentPayloads[1].input, "Now add caching");
    // Pinned byte-identical turn-1 instructions so prompt cache prefix stays intact!
    assert.equal(sentPayloads[1].instructions, sentPayloads[0].instructions);
    // Reported 80% cache hit cleanly!
    assert.equal(data2.usage.input_tokens, 200);
    assert.equal(data2.usage.cache_read_input_tokens, 800);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Architect Responses isolates threads by toolsHash and effort=none avoids unnecessary Stage-1 retries", async () => {
  const responsePayloads = [];
  let autoTriggers = 0;

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || "GET").toUpperCase();
    if (u.includes("/api/scenes")) {
      return Response.json({ scenes: [{ id: "proj_iso", ownerId: "u_iso", name: "Default" }] });
    }
    if (u.endsWith("/api/v1/responses")) {
      const body = JSON.parse(init.body);
      responsePayloads.push(body);
      const id = `resp_iso_${responsePayloads.length}`;
      return new Response(
        makeSseStream([
          { type: "response.created", response: { id } },
          {
            type: "response.completed",
            response: {
              id,
              status: "completed",
              output_text: JSON.stringify({ mode: "final", text: `Reply ${responsePayloads.length}` }),
              usage: { input_tokens: 1000, output_tokens: 20, input_tokens_details: { cached_tokens: 0 } },
            },
          },
        ]),
        { status: 200, headers: { "content-type": "text/event-stream", "x-pascal-credits-used": "1.25" } },
      );
    }
    if (u.includes("/api/workspace/automations") && method === "GET") {
      return Response.json({ automations: [] });
    }
    if (u.includes("/api/workspace/automations") && method === "POST") {
      const payload = JSON.parse(init.body);
      if (payload.command.action === "create") {
        return Response.json({ automation: { id: "auto_fast", revision: 1 } });
      }
      if (payload.command.action === "trigger") {
        autoTriggers += 1;
        return Response.json({ runId: `run_fast_${autoTriggers}` });
      }
    }
    if (u.includes("/api/project-runs/")) {
      return Response.json({
        run: {
          id: "run_fast_1",
          status: "completed",
          credits: 0.003,
          result: {
            output_text: "Short title summary",
            usage: { input_tokens: 550, output_tokens: 15, input_tokens_details: { cached_tokens: 0 } },
          },
        },
      });
    }
    throw new Error(`Unexpected: ${method} ${u}`);
  };

  const hooks = await PascalAuthPlugin({}, { _fetch: mockFetch, pollIntervalMs: 5 });
  const authFn = async () => ({ type: "api", key: "sk_live_iso_test_key" });
  const loader = await hooks.auth.loader(authFn);

  const tools12 = [
    { name: "Read", description: "Read", input_schema: { properties: {} } },
    { name: "Write", description: "Write", input_schema: { properties: {} } },
    { name: "Edit", description: "Edit", input_schema: { properties: {} } },
    { name: "Bash", description: "Bash", input_schema: { properties: {} } },
    { name: "Glob", description: "Glob", input_schema: { properties: {} } },
  ];
  const tools4 = tools12.slice(0, 4);

  // Main turn 1 (5 tools)
  await loader.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    headers: { "x-magpie-session": "s-iso" },
    body: JSON.stringify({
      model: "claude-opus-5-6-architect-pro",
      stream: false,
      tools: tools12,
      messages: [{ role: "user", content: "Start task" }],
    }),
  });

  // Interleaved sidecar turn (4 tools) on same session & history
  await loader.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    headers: { "x-magpie-session": "s-iso" },
    body: JSON.stringify({
      model: "claude-opus-5-6-architect-pro",
      stream: false,
      tools: tools4,
      messages: [
        { role: "user", content: "Start task" },
        { role: "assistant", content: "Reply 1" },
        { role: "user", content: "Sidecar prompt" },
      ],
    }),
  });

  // Main turn 2 (5 tools) -> must chain onto resp_iso_1 with identical instructions, NOT sidecar's resp_iso_2!
  await loader.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    headers: { "x-magpie-session": "s-iso" },
    body: JSON.stringify({
      model: "claude-opus-5-6-architect-pro",
      stream: false,
      tools: tools12,
      messages: [
        { role: "user", content: "Start task" },
        { role: "assistant", content: "Reply 1" },
        { role: "user", content: "Continue main task" },
      ],
    }),
  });

  assert.equal(responsePayloads[0].previous_response_id, undefined);
  assert.equal(responsePayloads[1].previous_response_id, undefined);
  assert.equal(responsePayloads[2].previous_response_id, "resp_iso_1");
  assert.equal(responsePayloads[2].instructions, responsePayloads[0].instructions);

  // Credits from x-pascal-credits-used header were counted (3 * 1.25 = 3.75)
  const usageBefore = await hooks.auth.usage(authFn);
  assert.equal(usageBefore.balance, "3.75 cr used");

  // Automation with effort="none" should NOT trigger wasted Stage-1 retries on concise plain-text reply
  const fastRes = await loader.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    headers: { "x-magpie-effort": "none" },
    body: JSON.stringify({
      model: "claude-haiku-5-5",
      stream: false,
      tools: tools4,
      messages: [{ role: "user", content: "Summarize briefly" }],
    }),
  });
  assert.equal(fastRes.status, 200);
  assert.equal(autoTriggers, 1);
});

test("v0.2.2 fixes: Codex predictions interception, pascal/ prefix, Windows forward-slash dirs, and document blocks", async () => {
  // 1. Codex JSON-schema composer_predictions intercepted locally
  const codexPredBody = {
    model: "claude-opus-5-6-architect-pro",
    stream: true,
    messages: [
      { role: "user", content: "fix the login bug" },
      { role: "assistant", content: "Fixed it; tests pass." },
      {
        role: "user",
        content:
          'Predict the user\'s next message.\n\nReturn only JSON matching this schema: {"type":"object","properties":{"suggestion":{"anyOf":[{"type":"string"},{"type":"null"}]}},"required":["suggestion"]}.',
      },
    ],
  };
  assert.deepEqual(_internal.detectInternalHousekeeping(codexPredBody, true), {
    kind: "codex_prediction",
    reply: '{"suggestion":null}',
  });
  assert.equal(_internal.detectInternalHousekeeping(codexPredBody, false), null);

  // Schema-only via output_config.format.schema
  assert.deepEqual(
    _internal.detectInternalHousekeeping(
      {
        stream: false,
        output_config: { format: { type: "json_schema", schema: { properties: { suggestion: {} } } } },
        messages: [{ role: "user", content: "Next?" }],
      },
      true,
    ),
    { kind: "codex_prediction", reply: '{"suggestion":null}' },
  );

  // Orca plain-text composer prediction
  assert.deepEqual(
    _internal.detectInternalHousekeeping(
      {
        stream: true,
        messages: [
          {
            role: "user",
            content:
              "Write the message the user is most likely to send you next. Reply NO_PREDICTION only if the user has said they are done.",
          },
        ],
      },
      true,
    ),
    { kind: "codex_prediction", reply: "NO_PREDICTION" },
  );

  // Normal user message mentioning "suggestion" must NOT be falsely intercepted
  assert.equal(
    _internal.detectInternalHousekeeping(
      {
        stream: true,
        messages: [{ role: "user", content: 'Can you add a "suggestion" field to our API response?' }],
      },
      true,
    ),
    null,
  );

  // End-to-end through loader.fetch: zero upstream calls, valid SSE returning {"suggestion":null}
  let upstreamCalled = 0;
  const hooks = await PascalAuthPlugin(
    {},
    {
      _fetch: async () => {
        upstreamCalled += 1;
        throw new Error("Should not hit upstream for Codex prediction");
      },
    },
  );
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: "sk_live_pred_test" }));
  const predRes = await loader.fetch("https://editor.pascal.app/v1/messages", {
    method: "POST",
    body: JSON.stringify(codexPredBody),
  });
  assert.equal(predRes.status, 200);
  assert.equal(upstreamCalled, 0);
  const predSse = await parseAnthropicSse(predRes);
  const predText = predSse
    .filter((e) => e.data?.delta?.type === "text_delta")
    .map((e) => e.data.delta.text)
    .join("");
  assert.equal(predText, '{"suggestion":null}');

  // 2. pascal/ provider prefix stripped before routing
  assert.deepEqual(_internal.resolveTargetEngine("pascal/claude-opus-5-6-architect-pro", {}), {
    mode: "architect",
    modelId: "architect-pro",
  });
  assert.deepEqual(_internal.resolveTargetEngine("pascal/gpt-6-3-astra", {}), {
    mode: "automation",
    modelId: "gpt-6-3-astra",
    effort: "medium",
  });

  // 3. Windows forward-slash home & temp directories rejected; real project accepted
  assert.equal(_internal.extractWorkspaceProjectInfo({}, "cc:", "C:/Users/Hanpiye"), null);
  assert.equal(_internal.extractWorkspaceProjectInfo({}, "cc:", "C:/Users"), null);
  assert.equal(_internal.extractWorkspaceProjectInfo({}, "cc:", "C:/Users/Hanpiye/AppData/Local/Temp"), null);
  assert.equal(_internal.extractWorkspaceProjectInfo({}, "cc:", "C:\\Windows\\Temp"), null);
  assert.equal(_internal.extractWorkspaceProjectInfo({}, "cc:", "D:/Desktop/my-app")?.projectName, "cc:my-app");

  // 4. Plain-text document blocks extracted cleanly
  const docText = _internal.extractStableMessageText([
    { type: "document", source: { type: "text", data: "Spec section 1" } },
    { type: "text", text: "Summarize above" },
  ]);
  assert.match(docText, /Spec section 1/);
  assert.match(docText, /Summarize above/);

  // 5. buildResponsesInputSlice omits spurious "Hello" when retrying with empty slice + extraHint
  const retrySlice = _internal.buildResponsesInputSlice(
    [{ role: "user", content: "Inspect repo" }],
    1,
    true,
    new Map(),
    "Inspect repo",
    "Inspect repo",
    "Reminder: output JSON only.",
  );
  assert.equal(retrySlice.startsWith("Hello"), false);
  assert.match(retrySlice, /Reminder: output JSON only\./);
});

test("v0.2.2 fixes: wrap-around 429 slot rotation, 404 automation recovery, and concurrent create deduplication", async () => {
  let createCalls = 0;
  const triggeredIds = [];
  let deletedOnce = false;
  let triggerSeq = 0;

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || "GET").toUpperCase();
    if (u.includes("/api/scenes")) {
      return Response.json({ scenes: [{ id: "proj_rot", ownerId: "u_rot", name: "Default" }] });
    }
    if (u.includes("/api/workspace/automations") && method === "GET") {
      await new Promise((r) => setTimeout(r, 15));
      return Response.json({ automations: [] });
    }
    if (u.includes("/api/workspace/automations") && method === "POST") {
      const payload = JSON.parse(init.body);
      if (payload.command.action === "create") {
        createCalls += 1;
        const name = payload.command.specification.name;
        return Response.json({ automation: { id: `auto_${name}_${createCalls}`, revision: 1 } });
      }
      if (payload.command.action === "trigger") {
        triggerSeq += 1;
        triggeredIds.push(payload.command.id);
        // Simulate 429 on slot 1 -> rotates to slot 2; then later 429 on slot 2 -> wraps back to slot 1!
        if (triggerSeq === 1 || triggerSeq === 3) {
          return Response.json({ message: "hourly limit" }, { status: 429 });
        }
        // Simulate deleted automation returning 404 once -> evicts cache and recreates
        if (triggerSeq === 5 && !deletedOnce) {
          deletedOnce = true;
          return Response.json({ message: "automation not found" }, { status: 404 });
        }
        return Response.json({ runId: `run_${triggerSeq}` });
      }
    }
    if (u.includes("/api/project-runs/")) {
      return Response.json({
        run: {
          id: u.split("/").pop(),
          status: "completed",
          credits: 1,
          result: { output_text: "OK", usage: { input_tokens: 100, output_tokens: 5 } },
        },
      });
    }
    throw new Error(`Unexpected: ${method} ${u}`);
  };

  // Part A: Concurrent cold-start requests on same slot only create ONCE
  const hooksDedup = await PascalAuthPlugin({}, { _fetch: mockFetch, pollIntervalMs: 5, maxSlots: 2 });
  const loaderDedup = await hooksDedup.auth.loader(async () => ({ type: "api", key: "sk_live_dedup_key" }));
  const state = new _internal.PascalRuntimeState();
  const [id1, id2] = await Promise.all([
    state.ensureSavedAutomation({
      origin: "https://editor.pascal.app",
      apiKey: "sk_live_dedup_key",
      workspaceId: "personal:u_rot",
      projectId: "proj_rot",
      kind: "chat",
      modelId: "claude-sonnet-5-6",
      effort: "medium",
      slot: 1,
      instructions: "Test",
      maxCredits: 300,
      maxDurationSec: 600,
      upstreamFetch: mockFetch,
    }),
    state.ensureSavedAutomation({
      origin: "https://editor.pascal.app",
      apiKey: "sk_live_dedup_key",
      workspaceId: "personal:u_rot",
      projectId: "proj_rot",
      kind: "chat",
      modelId: "claude-sonnet-5-6",
      effort: "medium",
      slot: 1,
      instructions: "Test",
      maxCredits: 300,
      maxDurationSec: 600,
      upstreamFetch: mockFetch,
    }),
  ]);
  assert.equal(id1, id2);
  assert.equal(createCalls, 1);

  // Part B: Wrap-around 429 rotation (slot 1 -> slot 2 -> wrap back to slot 1) + 404 recovery
  createCalls = 0;
  const reqBody = JSON.stringify({
    model: "claude-sonnet-5-6",
    stream: false,
    messages: [{ role: "user", content: "Ping" }],
  });

  // Req 1: slot 1 hits 429 -> rotates to slot 2 and succeeds
  const r1 = await loaderDedup.fetch("https://editor.pascal.app/v1/messages", { method: "POST", body: reqBody });
  assert.equal(r1.status, 200);
  // Req 2: starts on slot 2, hits 429 -> WRAPS around back to slot 1 and succeeds!
  const r2 = await loaderDedup.fetch("https://editor.pascal.app/v1/messages", { method: "POST", body: reqBody });
  assert.equal(r2.status, 200);
  assert.equal(triggeredIds[0].includes(":medium_"), true); // slot 1
  assert.equal(triggeredIds[1].includes(":medium:2_"), true); // slot 2
  assert.equal(triggeredIds[2].includes(":medium:2_"), true); // slot 2 (429)
  assert.equal(triggeredIds[3].includes(":medium_"), true); // wrapped to slot 1!

  // Req 3: cached slot 1 returns 404 -> evicts cache, recreates, and succeeds!
  const r3 = await loaderDedup.fetch("https://editor.pascal.app/v1/messages", { method: "POST", body: reqBody });
  assert.equal(r3.status, 200);
  assert.equal(deletedOnce, true);
  assert.notEqual(triggeredIds[5], triggeredIds[4]);
});

test("v0.2.2 fixes: trailing SSE flush, live thinking+completed text, unmetered usage card, 401 resilience, and thread TTL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "magpie-pascal-v022-"));
  try {
    let callIdx = 0;
    let automationsStatus = 200;
    const mockFetch = async (url) => {
      const u = String(url);
      if (u.includes("/api/scenes")) {
        return Response.json({ scenes: [{ id: "proj_sse", ownerId: "u_sse", name: "Default" }] });
      }
      if (u.includes("/api/workspace/automations")) {
        if (automationsStatus === 401) {
          return Response.json({ error: "expired" }, { status: 401 });
        }
        return Response.json({ automations: [] });
      }
      if (u.endsWith("/api/v1/responses")) {
        callIdx += 1;
        // Emit thinking delta, NO output_text delta, and an UNTERMINATED final data: line (no trailing \n)
        const stream = makeSseStream([
          `data: ${JSON.stringify({ type: "response.created", response: { id: `resp_tr_${callIdx}` } })}\n\n`,
          `data: ${JSON.stringify({ type: "response.reasoning_summary_text.delta", delta: "Deep thought" })}\n\n`,
          `data: ${JSON.stringify({
            type: "response.completed",
            response: {
              id: `resp_tr_${callIdx}`,
              status: "completed",
              output_text: "Final answer without trailing newline",
              usage: {
                input_tokens: 321500,
                output_tokens: 1000,
                input_tokens_details: { cached_tokens: 0 },
              },
            },
          })}`,
        ]);
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      throw new Error(`Unexpected: ${u}`);
    };

    const magpieMock = { ...makeMockMagpie(), cardActions: true };
    const hooks = await PascalAuthPlugin({ directory: dir, magpie: magpieMock }, { _fetch: mockFetch });
    const authFn = async () => ({ type: "api", key: "sk_live_v022_card_key" });
    const loader = await hooks.auth.loader(authFn);

    const res = await loader.fetch("https://editor.pascal.app/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "claude-opus-5-6-architect-pro",
        stream: true,
        messages: [{ role: "user", content: "Explain" }],
      }),
    });
    assert.equal(res.status, 200);
    const events = await parseAnthropicSse(res);
    const thinking = events
      .filter((e) => e.data?.delta?.type === "thinking_delta")
      .map((e) => e.data.delta.thinking)
      .join("");
    const text = events
      .filter((e) => e.data?.delta?.type === "text_delta")
      .map((e) => e.data.delta.text)
      .join("");
    const msgDelta = events.find((e) => e.event === "message_delta");

    assert.equal(thinking, "Deep thought");
    assert.equal(text, "Final answer without trailing newline");
    assert.equal(msgDelta.data.usage.input_tokens, 321500);
    assert.equal(msgDelta.data.usage.output_tokens, 1000);
    assert.equal(msgDelta.data.usage.magpie_cache_unknown, true);

    // Usage card: no misleading "cache 0.0%", dedicated Responses (unmetered) row with token totals
    const usageOk = await hooks.auth.usage(authFn);
    const totalWin = usageOk.windows.find((w) => w.name === "Total spent");
    assert.equal(totalWin.display.includes("cache 0.0%"), false);
    const unmeteredWin = usageOk.windows.find((w) => w.name === "Responses (unmetered)");
    assert.ok(unmeteredWin);
    assert.equal(unmeteredWin.display, "1 turn · 321.5K in / 1K out");

    // When /api/workspace/automations returns 401, credit windows & balance are STILL preserved!
    automationsStatus = 401;
    const usage401 = await hooks.auth.usage(authFn);
    assert.equal(usage401.signIn, "expired");
    assert.equal(usage401.balance, "0 cr used");
    assert.ok(usage401.windows.some((w) => w.name === "Responses (unmetered)"));

    // Thread TTL eviction: write an expired 10-day-old thread to ledger and reload
    const ledgerPath = join(dir, "pascal-credits-usage.json");
    const ledger1 = new _internal.PascalCreditLedger(ledgerPath);
    ledger1.threads.set("expired-key", {
      lastResponseId: "resp_old",
      updatedAt: Date.now() - 10 * 24 * 60 * 60 * 1000,
    });
    ledger1.threads.set("fresh-key", {
      lastResponseId: "resp_fresh",
      updatedAt: Date.now(),
    });
    ledger1.save();
    const ledger2 = new _internal.PascalCreditLedger(ledgerPath);
    assert.equal(ledger2.getThread("expired-key"), undefined);
    assert.equal(ledger2.getThread("fresh-key")?.lastResponseId, "resp_fresh");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});



