// src/host/index.ts
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
var name = "seekdive-companion";
var inject = [];
var version = "0.3.0-rc.3";
var protocol = await import("@deepseek-ai/dsh-cua/protocol").catch(() => void 0);
var read = /* @__PURE__ */ new Set(["getCapabilities", "listApps", "findApps", "listWindows", "listActions", "getActionSchema", "screenshot", "getState"]);
var known = /* @__PURE__ */ new Set([...read, "getApp", "launchApp", "activate", "show", "performAction", "invoke", "toggleMouse", "mouseMove", "click", "setValue", "selectText", "typeText", "paste", "pressKey", "sendKeyEvent", "scroll", "drag"]);
var methodName = (m) => typeof m === "string" && known.has(m) ? m : "unknown";
var controlled = (e) => e.name === "cua" || e.name === "cua_run_code";
function runtimeError() {
  if (!protocol?.SystemInputRequest?.safeParse) return "\u7F3A\u5C11 CUA \u534F\u8BAE";
  for (const base of [import.meta.url, process.argv[1]].filter(Boolean)) {
    const require2 = createRequire(base);
    for (const pkg of ["dsh", "dsh-cua", "dsh-tools"]) {
      try {
        if (require2("@deepseek-ai/" + pkg + "/package.json").version !== version) return "\u7248\u672C\u4E0D\u517C\u5BB9 \xB7 \u9700\u8981 DSH " + version;
      } catch {
        if (base === import.meta.url) return "\u65E0\u6CD5\u6838\u9A8C DSH \u7248\u672C";
      }
    }
  }
}
function request(e) {
  if (e.name !== "cua") return;
  const result = protocol?.SystemInputRequest.safeParse(e.arguments);
  if (result?.success) return result.data;
}
function contentOk(message) {
  return message && !message.isError && Array.isArray(message.content) && message.content.some((b) => b?.type === "text" ? typeof b.text === "string" && !!b.text.trim() : b?.type === "image" && !!(b.data || b.source || b.url));
}
function apply(ctx, config = {}) {
  let error = runtimeError();
  let guardReady = false;
  let routesReady = false;
  function checkServices() {
    const sessions = ctx.get("sessions");
    if (!error && (!guardReady || !routesReady || !ctx.get("agents")?.get || !sessions?.get || !sessions?.flush))
      incompatible("\u7F3A\u5C11 DSH \u670D\u52A1\u6216\u95E8\u63A7\u5C1A\u672A\u5C31\u7EEA");
  }
  const states = /* @__PURE__ */ new Map();
  const peers = /* @__PURE__ */ new Map();
  const calls = /* @__PURE__ */ new WeakMap();
  const current = new AsyncLocalStorage();
  const agent = (s) => ctx.get("agents")?.get?.(s.id);
  const status = (s) => agent(s)?.status ?? "unknown";
  function state(id) {
    let s = states.get(id);
    if (!s) {
      if (states.size >= 256) {
        const victim = [...states.values()].find((v) => v.phase === "active" && !v.pending.size && !v.inFlight && !v.executions && !ctx.get("sessions")?.get?.(v.id) && ![...peers.values()].includes(v.id));
        if (victim) states.delete(victim.id);
        else incompatible("\u4F1A\u8BDD\u5BB9\u91CF\u5DF2\u6EE1\uFF0C\u5DF2\u6682\u505C CUA");
      }
      s = { id, phase: error ? "incompatible" : "active", handoffEpoch: 0, pending: /* @__PURE__ */ new Set(), inFlight: 0, executions: 0 };
      if (states.size < 256) states.set(id, s);
    }
    return s;
  }
  function snapshot(s) {
    return {
      phase: s.phase,
      handoffEpoch: s.handoffEpoch,
      agentStatus: status(s),
      pending: s.pending.size,
      inFlight: s.inFlight,
      target: s.requiredTarget ?? s.target,
      action: s.action,
      lastBlocked: s.lastBlocked,
      stopReason: s.stopReason,
      compatible: !error,
      compatReason: error
    };
  }
  function send(res, s) {
    if (!res.destroyed && !res.writableEnded) res.write("data: " + JSON.stringify(snapshot(s)) + "\n\n");
  }
  function publish(s, event) {
    console.info("[SeekDive]", JSON.stringify({ at: Date.now(), session: s.id, event, ...snapshot(s) }));
    for (const [res, id] of peers) if (id === s.id) send(res, s);
  }
  function incompatible(reason) {
    error = reason;
    console.error("[SeekDive]", reason);
    for (const s of states.values()) {
      s.phase = "incompatible";
      s.wake?.();
      publish(s, "incompatible");
    }
  }
  function quiet(s) {
    return status(s) === "idle" && !s.pending.size && !s.inFlight && !s.executions;
  }
  function settle(s) {
    if ((s.phase === "taking_over" || s.phase === "stop_unconfirmed") && quiet(s)) {
      s.phase = "taken_over";
      s.stopReason = void 0;
      s.requiredTarget = s.target && { ...s.target };
      publish(s, "quiescent");
      s.wake?.();
    }
  }
  async function take(s) {
    if (s.phase === "taking_over" || s.phase === "taken_over" || error) return;
    const epoch = ++s.handoffEpoch;
    s.phase = "taking_over";
    s.observation = void 0;
    s.stopReason = void 0;
    publish(s, "takeover");
    const live = agent(s);
    if (live && live.status !== "idle") {
      try {
        live.cancel({ kind: "user" });
        publish(s, "cancel requested");
        void live.whenIdle().then(() => settle(s), () => {
        });
      } catch {
        publish(s, "cancel unconfirmed");
      }
    }
    settle(s);
    if (s.phase !== "taking_over") return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (s.handoffEpoch === epoch && s.phase === "taking_over") {
          settle(s);
          if (s.phase === "taking_over") {
            s.phase = "stop_unconfirmed";
            s.stopReason = "\u5C1A\u672A\u786E\u8BA4\u7A7A\u95F2\u3001\u5BA1\u6279\u7ED3\u6E05\u53CA\u539F\u751F\u64CD\u4F5C\u7ED3\u675F\uFF0C\u8BF7\u52FF\u7F16\u8F91";
            publish(s, "timeout");
          }
        }
        resolve();
      }, config.stopTimeoutMs ?? 5e3);
      s.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    if (epoch === s.handoffEpoch) s.wake = void 0;
  }
  function deny(e, stage) {
    if (!controlled(e)) return;
    checkServices();
    const id = e.agent?.id;
    if (!id) return "SeekDive \xB7 \u7F3A\u5C11\u4F1A\u8BDD";
    const s = state(id);
    const call = calls.get(e);
    const m = e.name === "cua_run_code" ? e.name : methodName(e.arguments?.method);
    const observing = s.phase === "resuming_observe" || s.phase === "resuming_await_decision";
    const op = observing && request(e);
    const stale = !call || call.state !== s || call.epoch !== s.handoffEpoch;
    if (!error && !stale && config.policy !== "deny" && (s.phase === "active" || observing && (m === "cua_run_code" || op && read.has(op.method) && !(op.method === "getState" && op.params.showDiff)))) return;
    const reason = "SeekDive \xB7 " + (error || (stale ? "\u5BA1\u6279\u5DF2\u8FC7\u671F" : observing ? "\u4EC5\u53EF\u590D\u7528\u5DF2\u6709\u7A97\u53E3\u5BF9\u8C61\u5B8C\u6574\u89C2\u5BDF\u3002\u8BF7 inspect \u7ED3\u679C\u5E76\u7ED3\u675F\u811A\u672C\uFF0C\u7B49\u5F85\u4E0B\u4E00\u51B3\u7B56\u6B65\u9AA4" : "CUA \u5DF2\u62E6\u622A \xB7 " + s.phase));
    s.lastBlocked = { method: m, phase: s.phase, reason, at: Date.now() };
    publish(s, stage + " denied");
    return reason;
  }
  function unlock(s, o) {
    if (s.phase === "resuming_await_decision" && s.observation === o && o.returnedToModel && o.resultSeq !== void 0 && o.step !== void 0 && o.step > o.resultSeq) {
      s.phase = "active";
      s.requiredTarget = void 0;
      publish(s, "unlock step/start " + o.step);
    }
  }
  function reset(s) {
    s.observation = void 0;
    s.phase = "resuming_observe";
    publish(s, "observation invalid");
  }
  function hook(event, listener, prepend = false) {
    try {
      if (typeof ctx.on(event, listener, { prepend }) !== "function") incompatible("\u65E0\u6CD5\u6CE8\u518C " + event);
    } catch {
      incompatible("\u7F3A\u5C11 " + event);
    }
  }
  hook("tools/pre-execute", async (e, next) => {
    if (!controlled(e)) return next();
    if (e.agent?.id) {
      const s = state(e.agent.id);
      calls.set(e, { state: s, epoch: s.handoffEpoch });
    }
    const reason = deny(e, "pre");
    if (reason) return { kind: "deny", reason };
    const d = await next();
    if (d.kind === "deny" || d.kind === "cancel") return d;
    const late = deny(e, "policy");
    return late ? { kind: "deny", reason: late } : { kind: "ask", reason: "SeekDive \xB7 " + e.name };
  }, true);
  ctx.inject(["tools"], (scope) => {
    try {
      guardReady = typeof scope.tools.guard((e) => deny(e, "guard")) === "function";
      if (!guardReady) incompatible("\u7F3A\u5C11 tools.guard");
      scope.effect(() => () => {
        guardReady = false;
      });
    } catch {
      incompatible("\u7F3A\u5C11 tools.guard");
    }
  });
  hook("tools/execute", async (e, next) => {
    if (!controlled(e)) return next();
    const reason = deny(e, "dispatch");
    if (reason) throw new Error(reason);
    const { state: s } = calls.get(e);
    s.executions++;
    try {
      return await current.run(e, next);
    } finally {
      s.executions--;
      settle(s);
    }
  }, true);
  hook("agent/status", ({ agent: agent2 }) => {
    const s = state(agent2.id);
    publish(s, "agent/status");
    settle(s);
  });
  hook("cua/operation-submit", ({ sessionId, method, target, finished }) => {
    const s = state(sessionId);
    const m = methodName(method);
    const t = target && { appId: target.appId, appName: target.appName, windowId: target.windowId };
    const e = current.getStore();
    const call = e && calls.get(e);
    if (call?.state === s && e?.name === "cua") {
      call.target = t;
      call.method = m;
    }
    if (t && (s.phase === "active" || s.phase === "taking_over") && (t.windowId || !s.target?.windowId || m === "activate" || m === "show")) s.target = t;
    s.inFlight++;
    s.action = action("submit", m);
    publish(s, "cua/operation-submit");
    if (!finished?.then) return incompatible("\u7F3A\u5C11 CUA finished");
    finished.then((r) => {
      if (t && t === s.target && (m === "activate" || m === "show") && r?.windowId) t.windowId = r.windowId;
      s.inFlight--;
      publish(s, "cua/finished");
      settle(s);
    }, () => incompatible("\u65E0\u6CD5\u786E\u8BA4\u539F\u751F\u64CD\u4F5C\u7ED3\u675F"));
  });
  function action(stage, m) {
    return stage + " \xB7 " + m + (m === "typeText" || m === "paste" ? " [redacted]" : "");
  }
  hook("cua/operation-prepare", ({ sessionId, method }) => {
    const s = state(sessionId);
    s.action = action("prepare", methodName(method));
    publish(s, "cua/operation-prepare");
  });
  hook("tools/result", (e, r) => {
    const call = calls.get(e);
    if (!call || e.name !== "cua" || r.isError) return;
    const { state: s, target: t } = call;
    if (s.phase !== "resuming_observe" || call.epoch !== s.handoffEpoch || !t || !e.callId || !e.rootCallId) return;
    const op = request(e);
    if (!op || op.method !== call.method || !(op.method === "screenshot" || op.method === "getState" && !op.params.showDiff)) return;
    const required = s.requiredTarget;
    if (!op.params.windowId || op.params.windowId !== t.windowId || required?.windowId && required.windowId !== t.windowId || required?.appId && required.appId !== t.appId) {
      publish(s, "target mismatch");
      return;
    }
    s.target = t;
    s.observation = { ...t, rootCallId: e.rootCallId, callId: e.callId, method: op.method, returnedToModel: false };
    s.phase = "resuming_await_decision";
    publish(s, "matched " + op.method);
  });
  hook("session/event", (session, { type, data, seq }) => {
    const s = state(session.id);
    if (type === "approval/asked" || type === "approval/decided") {
      if (type === "approval/asked") s.pending.add(data.id);
      else s.pending.delete(data.id);
      publish(s, type + " " + seq + (type === "approval/decided" ? " " + data.outcome : ""));
      settle(s);
    }
    if (type === "tool/result") publish(s, "tool/result " + seq + (data.message.isError ? " error" : " ok"));
    const o = s.observation;
    if (!o || s.phase !== "resuming_await_decision") return;
    if (type === "tool/result" && data.message.toolCallId === o.rootCallId) {
      if (!contentOk(data.message)) return reset(s);
      o.resultSeq = seq;
      publish(s, "observation committed " + seq);
      void Promise.resolve().then(() => ctx.get("sessions").flush(session)).then((ok) => {
        if (s.observation !== o || s.phase !== "resuming_await_decision") return;
        if (!ok) return reset(s);
        o.returnedToModel = true;
        publish(s, "session flushed " + seq);
        unlock(s, o);
      }).catch(() => {
        if (s.observation === o && s.phase === "resuming_await_decision") reset(s);
      });
    } else if (type === "step/start" && o.resultSeq !== void 0 && seq > o.resultSeq) {
      o.step = seq;
      publish(s, "step/start " + seq);
      unlock(s, o);
    } else if (type === "turn/end" && !o.returnedToModel && o.resultSeq === void 0) reset(s);
  });
  ctx.inject(["webServer"], (scope) => {
    if (!scope.webServer?.register) return incompatible("\u7F3A\u5C11 webServer.register");
    for (const endpoint of ["events", "takeover", "resume", "cancel-resume"]) {
      const dispose = scope.webServer.register({
        kind: "exact",
        path: "/api/seekdive/" + endpoint,
        async handler(req, res, peer) {
          const stream = endpoint === "events";
          if (!peer || req.method !== (stream ? "GET" : "POST")) {
            res.writeHead(403).end();
            return;
          }
          checkServices();
          let id;
          try {
            if (stream) id = new URL(req.url, "http://localhost").searchParams.get("session");
            else {
              if (!req.headers["content-type"]?.startsWith("application/json")) throw Error();
              let body = "";
              for await (const chunk of req) {
                body += chunk;
                if (body.length > 2048) throw Error();
              }
              id = JSON.parse(body).sessionId;
            }
            if (typeof id !== "string" || !/^[\w.-]{1,160}$/.test(id) || ctx.get("sessions")?.get && !ctx.get("sessions").get(id)) throw Error();
          } catch {
            res.writeHead(400).end();
            return;
          }
          const s = state(id);
          if (stream) {
            res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
            peers.set(res, id);
            res.once("close", () => peers.delete(res));
            send(res, s);
            return;
          }
          const resume = endpoint === "resume";
          let ok = false;
          if (!error && resume && s.phase === "taken_over" && quiet(s)) {
            s.handoffEpoch++;
            s.requiredTarget = s.target && { ...s.target };
            s.observation = void 0;
            s.phase = "resuming_observe";
            publish(s, "resume");
            ok = true;
          } else if (!error && !resume) {
            await take(s);
            ok = s.phase === "taken_over";
          }
          res.writeHead(ok ? 200 : 409, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          res.end(JSON.stringify({
            ok,
            ...snapshot(s),
            requiredTarget: s.requiredTarget,
            continuationHint: ok && resume ? "\u7528\u6237\u5DF2\u4EA4\u8FD8\u63A7\u5236\u6743\u3002\u590D\u7528\u539F\u6709\u7A97\u53E3\u5BF9\u8C61\uFF08\u4E0D\u8981 getApp\uFF09\uFF0C\u6838\u5BF9\u76EE\u6807 windowId " + (s.requiredTarget?.windowId ?? "\u987B\u660E\u786E") + "\u3002\u5148\u5355\u72EC inspect(await \u7A97\u53E3.getAccessibilityTree({showDiff:false})) \u6216\u622A\u56FE\u5E76\u7ED3\u675F\u811A\u672C\u3002\u4E0B\u4E00\u6B65\u6839\u636E\u65B0\u5185\u5BB9\u4FDD\u7559\u4EBA\u5DE5\u4FEE\u6539\uFF0C\u7EE7\u7EED\u539F\u4EFB\u52A1\u3002\u65E0\u6CD5\u590D\u7528\u65F6\u505C\u6B62\u5E76\u8BF4\u660E\u3002" : void 0
          }));
        }
      });
      scope.effect(() => dispose);
    }
    routesReady = true;
    scope.effect(() => () => {
      routesReady = false;
      for (const res of peers.keys()) res.end();
    });
    console.info("[SeekDive]", error ?? "routes ready " + version);
  });
  ctx.inject(["tools", "agents", "sessions", "webServer"], () => {
    if (guardReady && routesReady) checkServices();
    console.info("[SeekDive]", error ?? (guardReady && routesReady ? "host ready " + version : "initializing"));
  });
}
export {
  apply,
  inject,
  name
};
