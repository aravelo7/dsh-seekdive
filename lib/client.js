window.__ModuleLoader__.load({id:"dsh-seekdive-companion",factory:require=>{var module={exports:{}};var exports=module.exports;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.tsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);

// src/client/OverlayBar.tsx
var import_react = require("react");

// src/client/voice.ts
async function fillDraft(speech, audioBase64, signal, fill) {
  const result = await speech.transcribe({ audioBase64 }, signal);
  signal.throwIfAborted();
  if (!result.ok || !result.value.text?.trim()) throw Error();
  fill(result.value.text);
}
async function record(signal) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const stop = () => stream.getTracks().forEach((t) => t.stop());
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    await new Promise((resolve, reject) => {
      const finish = () => {
        if (recorder.state === "recording") recorder.stop();
      };
      recorder.ondataavailable = (e) => chunks.push(e.data);
      recorder.start();
      const timer = setTimeout(finish, 6e3);
      signal.addEventListener("abort", finish, { once: true });
      recorder.onerror = reject;
      recorder.onstop = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
    });
    stop();
    signal.throwIfAborted();
    const decoded = await new OfflineAudioContext(1, 1, 16e3).decodeAudioData(await new Blob(chunks).arrayBuffer());
    const pcm = decoded.getChannelData(0);
    const bytes = new Uint8Array(44 + pcm.length * 2);
    const v = new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode("RIFF    WAVEfmt                     data"));
    for (const [at, n] of [[4, bytes.length - 8], [16, 16], [24, 16e3], [28, 32e3], [40, bytes.length - 44]]) v.setUint32(at, n, true);
    for (const [at, n] of [[20, 1], [22, 1], [32, 2], [34, 16]]) v.setUint16(at, n, true);
    pcm.forEach((x, i) => v.setInt16(44 + 2 * i, 32767 * Math.min(1, Math.max(-1, x)), true));
    let data = "";
    for (const b of bytes) data += String.fromCharCode(b);
    return btoa(data);
  } finally {
    stop();
  }
}

// src/client/OverlayBar.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var labels = {
  active: "AI \u6267\u884C\u4E2D",
  taking_over: "\u6B63\u5728\u786E\u8BA4\u505C\u6B62\u2026",
  stop_unconfirmed: "\u505C\u6B62\u672A\u786E\u8BA4\uFF08\u5DF2\u62E6\u622A\uFF09",
  taken_over: "\u4F60\u5DF2\u63A5\u7BA1",
  resuming_observe: "\u5F85\u91CD\u65B0\u89C2\u5BDF\u76EE\u6807\u7A97\u53E3",
  resuming_await_decision: "\u5F85\u6A21\u578B\u91CD\u65B0\u51B3\u7B56",
  incompatible: "\u7248\u672C\u4E0D\u517C\u5BB9\uFF08\u5DF2\u4FDD\u62A4\uFF09"
};
var interactive = { pointerEvents: "auto", border: "1px solid #8886", borderRadius: 6, padding: "2px 6px" };
function OverlayBar({ useSessions, resolveSession, speech }) {
  const id = useSessions((s) => Object.values(s.byId).find((row) => row.retainedBy.mainView)?.id);
  const session = id && resolveSession(id);
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { "data-seekdive": "", style: {
    position: "absolute",
    top: 6,
    left: "50%",
    transform: "translateX(-50%)",
    width: "max-content",
    maxWidth: "94%",
    background: "var(--dsw-alias-bg-base, Canvas)",
    color: "inherit",
    border: "1px solid #8886",
    borderRadius: 12,
    boxShadow: "0 3px 12px #0002",
    padding: "5px 9px",
    fontSize: 12,
    pointerEvents: "none",
    display: "flex",
    alignItems: "center",
    gap: "3px 7px",
    flexWrap: "wrap"
  }, children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { children: "SeekDive" }),
    session ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)(Controls, { session, speech }, id) : "\u672A\u9009\u62E9\u4F1A\u8BDD"
  ] });
}
function Controls({ session, speech }) {
  const [feed, setFeed] = (0, import_react.useState)();
  const [draft, setDraft] = (0, import_react.useState)("");
  const [notice, setNotice] = (0, import_react.useState)("");
  const [busy, setBusy] = (0, import_react.useState)(false);
  const [mounted, setMounted] = (0, import_react.useState)(() => typeof speech()?.transcribe === "function");
  const voice = (0, import_react.useRef)(void 0);
  const phase = feed?.phase;
  (0, import_react.useEffect)(() => {
    const stream = new EventSource("/api/seekdive/events?session=" + encodeURIComponent(session.sessionId));
    stream.onmessage = (e) => setFeed(JSON.parse(e.data));
    stream.onerror = () => setFeed(void 0);
    const timer = setInterval(() => setMounted(typeof speech()?.transcribe === "function"), 2e3);
    return () => {
      stream.close();
      clearInterval(timer);
    };
  }, [session, speech]);
  (0, import_react.useEffect)(() => () => voice.current?.abort(), [phase]);
  async function dictate() {
    const service = speech();
    if (busy || !service) return;
    const controller = voice.current = new AbortController();
    setBusy(true);
    setNotice("\u5F55\u97F3 6 \u79D2\uFF0C\u4EC5\u586B\u8349\u7A3F");
    try {
      const audio = await record(controller.signal);
      await fillDraft(service, audio, controller.signal, (text) => setDraft((d) => d + text));
      setNotice("\u8BF7\u6838\u5BF9\u8349\u7A3F");
    } catch {
      setNotice("\u8BED\u97F3\u672A\u5B8C\u6210");
    } finally {
      setBusy(false);
    }
  }
  async function change(resume) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch("/api/seekdive/" + (resume ? "resume" : "takeover"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: session.sessionId })
      });
      const data = await res.json();
      if (!data.ok) {
        setNotice(data.stopReason || data.compatReason || "\u64CD\u4F5C\u672A\u53D7\u7406\uFF0C\u8BF7\u68C0\u67E5\u4F1A\u8BDD\u72B6\u6001");
        return;
      }
      if (resume) {
        const text = data.continuationHint + (draft.trim() ? "\n\u8865\u5145\u8BF4\u660E\uFF1A" + draft.trim() : "");
        const result = await session.prompt([{ type: "text", text }], "queue");
        if (!result.ok || !result.value.accepted) throw Error();
        setDraft("");
      }
    } catch {
      setNotice(resume ? "\u4EA4\u8FD8\u6216\u63D0\u4EA4\u672A\u786E\u8BA4\uFF0C\u8BF7\u91CD\u65B0\u63A5\u7BA1\u540E\u91CD\u8BD5" : "\u63A5\u7BA1\u672A\u786E\u8BA4\uFF0C\u8BF7\u68C0\u67E5\u8FDE\u63A5");
    } finally {
      setBusy(false);
    }
  }
  const t = feed?.target;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { role: "status", children: !phase ? "\u4E8B\u4EF6\u672A\u8FDE\u63A5\uFF0C\u65E0\u6CD5\u786E\u8BA4\u4FDD\u62A4" : phase === "active" && feed?.agentStatus === "idle" ? "AI \u7A7A\u95F2" : labels[phase] }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: t?.windowId ? (t.appName || "\u7A97\u53E3") + " \xB7 \u2026" + t.windowId.slice(-4) : "\u672A\u7ED1\u5B9A\u7A97\u53E3" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: feed?.action ?? "CUA \u2014" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
      "\u5F85\u5BA1\u6279 \xD7",
      feed?.pending ?? "\u2014"
    ] }),
    feed?.lastBlocked && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { children: [
      "\u4E0A\u6B21\u62E6\u622A ",
      feed.lastBlocked.method,
      "\uFF08",
      labels[feed.lastBlocked.phase],
      "\uFF09"
    ] }),
    !mounted && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "\u8BED\u97F3\u672A\u6302\u8F7D" }),
    phase === "taken_over" ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
        "input",
        {
          style: { ...interactive, width: 145 },
          "aria-label": "\u8865\u5145\u8BF4\u660E\uFF08\u53EF\u9009\uFF09",
          placeholder: "\u8865\u5145\u8BF4\u660E\uFF08\u53EF\u9009\uFF09",
          disabled: busy,
          value: draft,
          onChange: (e) => setDraft(e.target.value)
        }
      ),
      mounted && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { style: interactive, disabled: busy, onClick: dictate, children: "\u8BED\u97F3\u586B\u8349\u7A3F" }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { style: interactive, disabled: busy || feed?.agentStatus !== "idle", onClick: () => change(true), children: "\u4EA4\u8FD8\u63A7\u5236\u6743" })
    ] }) : phase && phase !== "incompatible" && /* @__PURE__ */ (0, import_jsx_runtime.jsx)("button", { style: interactive, disabled: busy || phase === "taking_over", onClick: () => change(false), children: phase === "stop_unconfirmed" ? "\u91CD\u65B0\u786E\u8BA4\u505C\u6B62" : "\u63A5\u7BA1" }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { role: "alert", children: feed?.compatReason || feed?.stopReason || notice }),
    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: { flexBasis: "100%" }, children: "\u4EA4\u8FD8\u540E\u5C06\u91CD\u65B0\u8BFB\u53D6\u76EE\u6807\u7A97\u53E3\u5E76\u5C06\u5F53\u524D\u5185\u5BB9\u53D1\u9001\u7ED9\u6A21\u578B\u3002\u4EC5\u62E6\u622A\u672C\u4F1A\u8BDD CUA\uFF0C\u6587\u4EF6\u3001\u7EC8\u7AEF\u7B49\u5176\u4ED6\u5DE5\u5177\u4ECD\u53EF\u64CD\u4F5C\u3002" })
  ] });
}

// src/client/index.tsx
var inject = ["slots", "sessions", "remote"];
function apply(ctx) {
  ctx.slots.inject("shell.overlay", () => ctx.slots.register({
    name: "shell.overlay",
    id: "seekdive-companion",
    inject: () => ({
      resolveSession: (id) => ctx.sessions.binding(id)?.session,
      speech: () => ctx.get("remote.speech")
    })
  }, OverlayBar));
}
return module.exports}});
