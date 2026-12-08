"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { spawn } = require("node:child_process");
const {
  OPENCODE_PROVIDERS,
  normalizeProvider,
  resolveOpenCodeModel,
  mergeKeys,
  mapOpenCodeBus,
  openCodeRunOpts,
  parseOpenCodeModels,
  providerEnv,
  opencodeModelsArgs,
} = require("../src/lib/opencode-providers");
const { normalizeReply } = require("../src/lib/permission");
const { globalLogger: logger } = require("../src/lib/logs");

function preferExe(found) {
  const hit = path.resolve(found);
  if (process.platform !== "win32") return hit;
  if (hit.toLowerCase().endsWith(".exe")) return hit;
  const fromShim = path.join(path.dirname(hit), "node_modules", "opencode-ai", "bin", "opencode.exe");
  if (fs.existsSync(fromShim)) return path.resolve(fromShim);
  return hit;
}

function findOpenCodeBin() {
  if (process.env.OPENCODE_BIN_PATH && fs.existsSync(process.env.OPENCODE_BIN_PATH)) {
    return preferExe(process.env.OPENCODE_BIN_PATH);
  }
  const home = os.homedir();
  const npmGlobal = path.join(home, "AppData", "Roaming", "npm");
  const names = process.platform === "win32" ? ["opencode.exe", "opencode.cmd", "opencode"] : ["opencode"];
  const candidates = [
    path.join(home, "AppData", "Local", "opencode", "bin", "opencode.exe"),
    path.join(npmGlobal, "node_modules", "opencode-ai", "bin", "opencode.exe"),
    path.join(npmGlobal, "opencode.cmd"),
    path.join(npmGlobal, "opencode.exe"),
    path.join(home, ".opencode", "bin", names[0]),
    path.join(home, ".local", "bin", "opencode"),
    "/usr/local/bin/opencode",
    "/usr/bin/opencode",
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return preferExe(c);
  }
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return preferExe(full);
    }
  }
  return "";
}

function agentForMode(mode) {
  return String(mode || "").toLowerCase().trim() === "agent" ? "build" : "plan";
}

function envName(providerId) {
  const hit = OPENCODE_PROVIDERS.find((p) => p.id === providerId);
  return hit ? hit.env : "DEEPSEEK_API_KEY";
}

function providerLabel(providerId) {
  const hit = OPENCODE_PROVIDERS.find((p) => p.id === providerId);
  return hit ? hit.label : providerId;
}

function referenceAlias(dir, used) {
  const base = path.basename(dir).replace(/[/\\\s`,]/g, "-") || "workspace";
  let alias = base;
  let n = 2;
  while (used.has(alias)) alias = `${base}-${n++}`;
  used.add(alias);
  return alias;
}

function normPath(dir) {
  const resolved = path.resolve(String(dir || "").trim());
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function withReferenceEnv(env, dirs) {
  const extras = (Array.isArray(dirs) ? dirs : []).map((dir) => String(dir || "").trim()).filter(Boolean);
  if (!extras.length) return env;
  let content = {};
  try {
    const parsed = JSON.parse(env.OPENCODE_CONFIG_CONTENT || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) content = parsed;
  } catch {}
  const existing = content.references;
  const refs = existing && typeof existing === "object" && !Array.isArray(existing) ? existing : {};
  const used = new Set(Object.keys(refs));
  const covered = new Set(
    Object.values(refs)
      .map((ref) => (ref && typeof ref === "object" ? ref.path : ""))
      .filter(Boolean)
      .map(normPath)
  );
  for (const dir of extras) {
    const key = normPath(dir);
    if (covered.has(key)) continue;
    covered.add(key);
    refs[referenceAlias(dir, used)] = { path: dir, description: `Wisp workspace: ${path.basename(dir)}` };
  }
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(Object.assign({}, content, { references: refs }));
  return env;
}

function spawnOpenCode(bin, args, opts) {
  const isCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  return spawn(bin, args, Object.assign({ windowsHide: true, shell: isCmd }, opts));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = addr && addr.port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on("error", reject);
  });
}

function runModelsCmd(bin, args, provider, env) {
  return new Promise((resolve) => {
    const p = spawnOpenCode(bin, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d.toString()));
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", () => resolve({ models: [], error: "falha ao chamar o OpenCode" }));
    p.on("close", () => {
      const models = parseOpenCodeModels(out, provider);
      if (models.length) return resolve({ models });
      const hint = String(err || out)
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .pop();
      resolve({ models: [], error: hint || `opencode models ${provider} não listou nada` });
    });
  });
}

async function listModels(bin, provider, env) {
  // Try verbose first so each model carries the catalog display name; fall back
  // to plain ids on CLIs that do not know `--verbose`.
  const attempts = [
    opencodeModelsArgs(provider, true),
    opencodeModelsArgs(provider, true, false),
    opencodeModelsArgs(provider, false, false),
  ];
  let last = { models: [], error: "" };
  for (const args of attempts) {
    const result = await runModelsCmd(bin, args, provider, env);
    if (result.models.length) return result;
    last = result;
  }
  return last;
}

async function waitHealthy(url, proc, timeoutMs = 20000) {
  const started = Date.now();
  for (;;) {
    if (proc.exitCode !== null && proc.exitCode !== undefined) {
      throw new Error(`opencode serve saiu (código ${proc.exitCode})`);
    }
    try {
      const res = await fetch(url + "/api/health");
      if (res.ok) return;
    } catch {}
    if (Date.now() - started > timeoutMs) throw new Error("OpenCode não respondeu a tempo.");
    await new Promise((r) => setTimeout(r, 150));
  }
}

async function openSession(url, resumeId, prompt) {
  if (resumeId) {
    try {
      const res = await fetch(`${url}/session/${encodeURIComponent(resumeId)}`);
      if (res.ok) return resumeId;
    } catch {}
  }
  const res = await fetch(url + "/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: String(prompt || "").slice(0, 60) || "Wisp",
      permission: [
        { permission: "question", pattern: "*", action: "deny" },
        { permission: "plan_enter", pattern: "*", action: "deny" },
        { permission: "plan_exit", pattern: "*", action: "deny" },
      ],
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text.trim() || `não criei sessão no OpenCode (${res.status})`);
  }
  const session = await res.json();
  if (!session || !session.id) throw new Error("OpenCode não devolveu o id da sessão.");
  return String(session.id);
}

function openCodeModelRef(modelId, variant) {
  const raw = String(modelId || "").trim();
  const slash = raw.indexOf("/");
  if (slash <= 0 || slash === raw.length - 1) return null;
  const ref = { providerID: raw.slice(0, slash), modelID: raw.slice(slash + 1) };
  if (variant) ref.variant = String(variant);
  return ref;
}

class OpenCodeAgent {
  constructor() {
    this.proc = null;
    this.busy = false;
    this.agentId = "";
    this.resumeId = "";
    this.cwd = "";
    this.lastUsage = null;
    this.cancelling = false;
    this.localUrl = "";
    this.pendingPermission = null;
    this.abortCtrl = null;
  }

  bind(agentId) {
    // ponytail: tool-only turns still have a session. Requiring assistant text
    // started a blank session and the model said it never saw the question.
    this.resumeId = agentId || "";
  }

  async probe(cfg) {
    const bin = findOpenCodeBin();
    if (!bin) {
      return {
        ok: false,
        error: "OpenCode CLI não foi encontrado. Instale o OpenCode e garanta que `opencode` está no PATH.",
      };
    }
    const provider = normalizeProvider(cfg && cfg.provider);
    const keys = mergeKeys(cfg && cfg.keys);
    const key = String(keys[provider] || "").trim();
    if (!key) {
      return {
        ok: false,
        error: `CLI ok. Insira a chave da API do ${providerLabel(provider)}.`,
        provider,
        cliPath: bin,
      };
    }
    const env = providerEnv(provider, key, process.env);
    const listed = await listModels(bin, provider, env);
    if (!listed.models.length) {
      return {
        ok: false,
        error: listed.error || "O OpenCode não devolveu modelos pra esse provedor.",
        provider,
        cliPath: bin,
      };
    }
    const model = resolveOpenCodeModel(cfg && cfg.model, provider, listed.models);
    return {
      ok: true,
      provider,
      cliPath: bin,
      models: listed.models,
      model,
      me: {
        name: "OpenCode",
        email: providerLabel(provider),
        keyName: key.slice(0, 6) + "…",
      },
    };
  }

  async send(cfg, text, onEvent) {
    if (this.busy) throw new Error("O Wisp ainda está no meio de uma resposta.");
    const prompt = String(text || "").trim();
    if (!prompt) return;

    this.busy = true;
    this.cancelling = false;
    this.pendingPermission = null;
    const started = Date.now();
    const msOf = () => Date.now() - started;

    try {
      onEvent({ type: "run-start", at: started });
      await this._run(cfg, prompt, onEvent, msOf);
    } catch (err) {
      if (this.cancelling) {
        this.busy = false;
        onEvent({ type: "run-cancel", ms: msOf() });
        return;
      }
      const message = err && err.message ? err.message : String(err);
      console.error("[opencode send]", message);
      this.busy = false;
      onEvent({ type: "run-error", text: message, ms: msOf() });
    } finally {
      this.busy = false;
      this.cancelling = false;
      this.proc = null;
      this.localUrl = "";
      this.pendingPermission = null;
      this.abortCtrl = null;
    }
  }

  async _run(cfg, prompt, onEvent, msOf) {
    const bin = findOpenCodeBin();
    if (!bin) throw new Error("OpenCode CLI não foi encontrado.");

    const provider = normalizeProvider(cfg && cfg.provider);
    const keys = mergeKeys(cfg && cfg.keys);
    const key = String(keys[provider] || "").trim();
    if (!key) throw new Error(`Chave da API do ${providerLabel(provider)} não configurada.`);

    const model = resolveOpenCodeModel(cfg && cfg.model, provider);
    const cwd = String((cfg && cfg.cwd) || "").trim() || process.cwd();
    this.cwd = cwd;

    const agent = agentForMode(cfg && cfg.mode);
    const opts = openCodeRunOpts(model, cfg && cfg.params);
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    this.localUrl = url;

    const env = withReferenceEnv(providerEnv(provider, key, process.env), cfg && cfg.dirs);
    // ponytail: permission asks only survive on the server API. `opencode run
    // --format json` auto-rejects every ask unless --auto is set and never
    // writes `permission.asked` to stdout, so Wisp's popup could never fire.
    const proc = spawnOpenCode(bin, ["serve", "--port", String(port), "--hostname", "127.0.0.1"], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc = proc;

    let errOut = "";
    proc.stderr.on("data", (chunk) => (errOut = (errOut + chunk.toString("utf8")).slice(-8000)));
    if (proc.stdout) proc.stdout.on("data", () => {});

    const abort = new AbortController();
    this.abortCtrl = abort;
    let sessionId = "";
    let sse = null;
    try {
      if (this.cancelling) throw new Error("cancelado");
      await waitHealthy(url, proc);
      sessionId = await openSession(url, this.resumeId, prompt);
      sse = await fetch(url + "/event", { signal: abort.signal, headers: { accept: "text/event-stream" } });
      if (!sse.ok || !sse.body) throw new Error(`stream de eventos do OpenCode falhou (${sse.status})`);
    } catch (err) {
      try { abort.abort(); } catch {}
      try { proc.kill(); } catch {}
      this.proc = null;
      this.localUrl = "";
      this.abortCtrl = null;
      throw err;
    }
    this.agentId = sessionId;
    this.resumeId = sessionId;

    const acc = {
      started: false,
      turnText: "",
      thinkingText: "",
      usage: null,
      finished: false,
      sessionId,
      pendingPermission: null,
    };
    const seenParts = new Set();

    return new Promise((resolve, reject) => {
      let settled = false;
      let endTimer = null;

      const cleanup = () => {
        try { abort.abort(); } catch {}
        try {
          if (proc.stdout) proc.stdout.destroy();
          if (proc.stderr) proc.stderr.destroy();
          proc.kill();
        } catch {}
        this.proc = null;
        this.abortCtrl = null;
      };

      const settle = (code) => {
        if (settled) return;
        settled = true;
        if (endTimer) clearTimeout(endTimer);
        cleanup();
        if (this.cancelling) {
          logger.warn("opencode", "Processo opencode cancelado pelo usuário.");
          this.busy = false;
          onEvent({ type: "run-cancel", ms: msOf() });
          resolve();
          return;
        }
        if (!acc.finished) {
          if (code !== 0 && code !== null && code !== undefined) {
            const errText = errOut.trim() || `opencode saiu com código ${code}`;
            logger.error("opencode", `OpenCode encerrou com erro (código ${code}): ${errText}`, { stderr: errOut.trim() });
            this.busy = false;
            reject(new Error(errText));
            return;
          }
          if (this.pendingPermission || acc.pendingPermission) {
            logger.warn("opencode", "OpenCode parou esperando permissão.");
            onEvent({ type: "run-error", text: "O OpenCode parou esperando permissão.", ms: msOf() });
          } else {
            logger.error("opencode", "OpenCode parou inesperadamente sem concluir a resposta.", { stderr: errOut.trim() });
            onEvent({ type: "run-end", status: "finished", usage: this.lastUsage, ms: msOf() });
          }
          this.busy = false;
        }
        resolve();
      };

      const scheduleSettle = () => {
        if (settled || endTimer) return;
        // ponytail: let the last part updates land before killing the server.
        endTimer = setTimeout(() => settle(0), 300);
      };

      const endTurn = () => {
        if (acc.finished) return scheduleSettle();
        acc.finished = true;
        this.busy = false;
        onEvent({ type: "run-end", status: "finished", usage: this.lastUsage, ms: msOf() });
        scheduleSettle();
      };

      const emitMapped = (events) => {
        for (const event of events) {
          if (event.type === "run-start") continue;
          if (event.type === "permission-request") this.pendingPermission = event;
          if (event.type === "permission-resolved") this.pendingPermission = null;
          if (event.type === "usage" || event.type === "run-end") this.lastUsage = event.usage || this.lastUsage;
          if (event.type === "run-end") {
            event.ms = msOf();
            this.busy = false;
            acc.finished = true;
            onEvent(event);
            scheduleSettle();
            continue;
          }
          onEvent(event);
        }
        if (acc.sessionId) {
          this.agentId = acc.sessionId;
          this.resumeId = acc.sessionId;
          sessionId = acc.sessionId;
        }
      };

      const handleEvent = (ev) => {
        if (!ev || typeof ev !== "object") return;
        const type = String(ev.type || "");
        if (type === "session.status") {
          const props = ev.properties || {};
          if (props.sessionID && props.sessionID !== sessionId) return;
          if (props.status && props.status.type === "idle") endTurn();
          return;
        }
        if (type === "session.error") {
          const props = ev.properties || {};
          if (props.sessionID && props.sessionID !== sessionId) return;
          const err = props.error && typeof props.error === "object" ? props.error : {};
          const data = err.data && typeof err.data === "object" ? err.data : {};
          acc.finished = true;
          this.busy = false;
          onEvent({ type: "run-error", text: String(data.message || err.message || "erro no OpenCode"), ms: msOf() });
          scheduleSettle();
          return;
        }
        if (type === "message.part.updated") {
          const part = ev.properties && ev.properties.part;
          if (!part || (part.sessionID && part.sessionID !== sessionId)) return;
          const partType = String(part.type || "");
          // ponytail: `message.part.updated` repeats the growing part; only emit
          // terminal states so text/tools are not duplicated every update.
          if (partType === "text" || partType === "reasoning") {
            if (!part.time || !part.time.end) return;
          } else if (partType === "tool") {
            const status = part.state && part.state.status;
            if (status !== "completed" && status !== "error") return;
          } else if (partType !== "step-start" && partType !== "step-finish") {
            return;
          }
          if (part.id) {
            if (seenParts.has(part.id)) return;
            seenParts.add(part.id);
          }
          emitMapped(mapOpenCodeBus(ev, acc));
          return;
        }
        if (type.indexOf("permission.") === 0) emitMapped(mapOpenCodeBus(ev, acc));
      };

      const reader = sse.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const consume = async () => {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buf += decoder.decode(chunk.value, { stream: true });
          const blocks = buf.split(/\r?\n\r?\n/);
          buf = blocks.pop();
          for (const block of blocks) {
            const data = block
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim())
              .join("");
            if (!data) continue;
            let ev;
            try { ev = JSON.parse(data); } catch { continue; }
            handleEvent(ev);
          }
        }
      };

      consume().catch((err) => {
        if (settled || this.cancelling) return;
        if (!acc.finished) {
          acc.finished = true;
          this.busy = false;
          onEvent({ type: "run-error", text: (err && err.message) || "stream de eventos caiu", ms: msOf() });
          scheduleSettle();
        }
      });

      const body = { agent, parts: [{ type: "text", text: prompt }] };
      const modelRef = openCodeModelRef(model, opts.variant);
      if (modelRef) body.model = modelRef;

      fetch(`${url}/session/${encodeURIComponent(sessionId)}/message`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: abort.signal,
      })
        .then(async (res) => {
          if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new Error(text.trim() || `opencode respondeu ${res.status}`);
          }
          await res.json().catch(() => null);
          if (!settled) endTurn();
        })
        .catch((err) => {
          if (settled || this.cancelling) return;
          if (!acc.finished) {
            acc.finished = true;
            this.busy = false;
            onEvent({ type: "run-error", text: (err && err.message) || "opencode falhou", ms: msOf() });
            scheduleSettle();
          }
        });

      proc.on("error", (err) => {
        if (settled) return;
        logger.error("opencode", `Falha no processo opencode: ${err.message}`, { code: err.code, stack: err.stack });
        settle(null);
      });
      proc.on("close", (code) => settle(code));
    });
  }

  async respondPermission(payload) {
    const url = this.localUrl;
    if (!url) return false;
    const reply = normalizeReply(payload && payload.response);
    const permissionId = String((payload && payload.permissionId) || "");
    if (!permissionId) return false;
    const res = await fetch(`${url}/permission/${encodeURIComponent(permissionId)}/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reply }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(text.trim() || `permissão recusada pelo OpenCode (${res.status})`);
    }
    this.pendingPermission = null;
    return true;
  }

  async cancel() {
    if (!this.busy) return false;
    this.cancelling = true;
    if (this.abortCtrl) {
      try { this.abortCtrl.abort(); } catch {}
    }
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        /* already dead */
      }
    }
    return true;
  }

  async close() {
    await this.cancel();
    this.agentId = "";
    this.resumeId = "";
    this.cwd = "";
    this.lastUsage = null;
    this.localUrl = "";
    this.pendingPermission = null;
    this.abortCtrl = null;
  }
}

module.exports = {
  OpenCodeAgent,
  findOpenCodeBin,
  agentForMode,
  withReferenceEnv,
  openCodeModelRef,
  OPENCODE_PROVIDERS,
  normalizeProvider,
  mergeKeys,
  resolveOpenCodeModel,
};
