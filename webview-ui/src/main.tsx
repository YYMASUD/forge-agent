import { memo, useEffect, useReducer, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Markdown from "react-markdown";
import highlight from "rehype-highlight";
import { getPreset } from "../../src/providers/presets";
import type {
  ExtensionToWebview,
  Mode,
  SavedTask,
  SidebarSettings,
  WebviewToExtension,
} from "../../src/shared/types";
import { Settings } from "./Settings";
import { session, type Entry } from "./session";
import "./style.css";

declare function acquireVsCodeApi(): { postMessage(message: WebviewToExtension): void };
const host = acquireVsCodeApi();
type Page = "chat" | "settings" | "history";

// Only render presentation elements; model output cannot embed images, open links,
// inject controls or become an approval action.
const proseElements = [
  "p",
  "br",
  "strong",
  "em",
  "del",
  "blockquote",
  "ul",
  "ol",
  "li",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "pre",
  "code",
  "span",
];
const Prose = memo(function Prose({ text }: { text: string }) {
  return (
    <Markdown skipHtml allowedElements={proseElements} unwrapDisallowed rehypePlugins={[highlight]}>
      {text}
    </Markdown>
  );
});

function Message({
  entry,
  live,
  decide,
}: {
  entry: Entry;
  live: boolean;
  decide: (id: string, approved: boolean) => void;
}) {
  switch (entry.type) {
    case "assistant":
      return (
        entry.text && (
          <article>
            <h3>Assistant</h3>
            <Prose text={entry.text} />
          </article>
        )
      );
    case "toolRequest":
      return (
        <article className="approval">
          <h3>Approval requested · {entry.tool.name}</h3>
          {/* MCP previews contain the actual parsed arguments and pinned destination.
              Don't show the model's raw (potentially ambiguous) JSON as a second authority. */}
          {!(
            entry.preview &&
            ["list_mcp_tools", "use_mcp_tool", "access_mcp_resource"].includes(entry.tool.name)
          ) && <pre>{JSON.stringify(entry.tool.params, null, 2)}</pre>}
          {entry.preview && (
            <>
              <h4>Preview</h4>
              <pre>{entry.preview}</pre>
            </>
          )}
          {live && !entry.decision ? (
            <div className="row">
              <button onClick={() => decide(entry.id, true)}>Approve</button>
              <button className="secondary" onClick={() => decide(entry.id, false)}>
                Deny
              </button>
            </div>
          ) : (
            <small>{entry.decision ?? "No longer pending"}</small>
          )}
        </article>
      );
    case "toolResult":
      return (
        <details>
          <summary>
            {entry.tool} · {entry.result.ok ? "Success" : "Failed"}
          </summary>
          <pre>{entry.result.output}</pre>
        </details>
      );
    case "done":
      return <p role="status">{entry.summary}</p>;
    case "error":
      return (
        <p className="error" role="alert">
          {entry.message}
        </p>
      );
  }
}

function App() {
  const [page, setPage] = useState<Page>("chat");
  const [settings, setSettings] = useState<SidebarSettings>();
  const [tasks, dispatch] = useReducer(session, []);
  const [savedTasks, setSavedTasks] = useState<SavedTask[]>([]);
  const [selected, select] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [modeOverride, setModeOverride] = useState<Mode>();
  const mode = modeOverride ?? settings?.defaultMode ?? "act";
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const current = tasks.at(-1);
  const busy = !!current && current.status !== "Finished";
  const task = selected === null ? undefined : tasks[selected];
  const live = !!task && task === current && busy;

  function newTask() {
    setPage("chat");
    if (busy) {
      select(tasks.length - 1);
      return;
    }
    select(null);
    setText("");
    setModeOverride(undefined);
    requestAnimationFrame(() => input.current?.focus());
  }
  const handlers = useRef({ newTask, live, page });
  useEffect(() => {
    handlers.current = { newTask, live, page };
  });
  useEffect(() => {
    function receive(event: MessageEvent<ExtensionToWebview>) {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      switch (msg.type) {
        case "history":
          setSavedTasks(msg.tasks);
          break;
        case "navigate":
          if (msg.page === "newTask") handlers.current.newTask();
          else setPage(msg.page);
          break;
        case "settings":
          setSettings(msg.settings);
          break;
        case "error":
          if (!handlers.current.live || handlers.current.page !== "chat") setNotice(msg.message);
          dispatch(msg);
          break;
        case "token":
        case "assistantStart":
        case "assistantEnd":
        case "toolRequest":
        case "toolResult":
        case "usage":
        case "done":
          dispatch(msg);
      }
    }
    window.addEventListener("message", receive);
    host.postMessage({ type: "ready" });
    return () => window.removeEventListener("message", receive);
  }, []);
  useEffect(() => {
    const el = transcript.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [task, page]);
  function send() {
    const prompt = text.trim();
    if (busy || !prompt || !settings) return;
    setNotice("");
    select(tasks.length);
    follow.current = true;
    dispatch({ type: "start", prompt, mode, modelLabel });
    setModeOverride(undefined);
    setText("");
    host.postMessage({ type: "newTask", text: prompt, mode });
  }
  function decide(id: string, approved: boolean) {
    if (!live || current?.status !== "Running") return;
    dispatch({ type: "decide", id, approved });
    host.postMessage({ type: "approve", id, approved });
  }
  const preset = settings && getPreset(settings.provider);
  const modelLabel = `${preset?.label ?? settings?.provider ?? "Forge"} · ${settings?.model || preset?.defaultModel || "No model selected"}`;
  return (
    <>
      <header>
        <strong>Forge</strong>
        <nav aria-label="Sidebar">
          <button className="secondary" onClick={newTask}>
            {busy ? "Active task" : "New task"}
          </button>
          {(["chat", "history", "settings"] as const).map((p) => (
            <button
              className="nav"
              key={p}
              aria-current={p === page ? "page" : undefined}
              onClick={() => setPage(p)}
            >
              {p}
            </button>
          ))}
        </nav>
      </header>
      {notice && (
        <div role="alert" className="error">
          {notice} <button onClick={() => setNotice("")}>Dismiss</button>
        </div>
      )}
      {page === "settings" ? (
        <main className="scroll">
          {settings ? (
            <Settings
              key={JSON.stringify(settings)}
              settings={settings}
              save={(values) => {
                setNotice("");
                host.postMessage({ type: "saveSettings", settings: { ...values } });
              }}
            />
          ) : (
            <p>Loading settings…</p>
          )}
        </main>
      ) : page === "history" ? (
        <main className="scroll">
          <h2>Session history</h2>
          {tasks.length === 0 && <p>No tasks in this session.</p>}
          <ol className="history">
            {tasks
              .map((t, index) => (
                <li key={index}>
                  <button
                    className="secondary"
                    onClick={() => {
                      select(index);
                      follow.current = true;
                      setPage("chat");
                    }}
                  >
                    <b>{t.prompt}</b>
                    <small>
                      {t.mode} · {t.status} · {t.modelLabel}
                    </small>
                  </button>
                </li>
              ))
              .reverse()}
          </ol>
          <h2>Saved task summaries</h2>
          {savedTasks.length === 0 && <p>No saved tasks in this workspace.</p>}
          {savedTasks.map((saved) => (
            <details key={saved.id}>
              <summary>{saved.prompt}</summary>
              <small>
                {new Date(saved.timestamp).toLocaleString()} · {saved.mode} · {saved.modelLabel}
              </small>
              <p className="plain">{saved.summary}</p>
              {saved.usage && (
                <p>
                  {saved.usage.inputTokens} in / {saved.usage.outputTokens} out · $
                  {saved.usage.cost.toFixed(4)}
                </p>
              )}
              <div className="row">
                {saved.checkpoints.map((id) => (
                  <button
                    key={id}
                    className="secondary"
                    disabled={busy}
                    onClick={() => {
                      if (!busy) host.postMessage({ type: "restoreCheckpoint", id });
                    }}
                  >
                    Restore checkpoint {id}
                  </button>
                ))}
                <button
                  className="secondary"
                  onClick={() => host.postMessage({ type: "deleteHistory", id: saved.id })}
                >
                  Delete saved summary
                </button>
              </div>
            </details>
          ))}
        </main>
      ) : (
        <>
          <div className="context">{task?.modelLabel ?? modelLabel}</div>
          <main
            className="scroll"
            ref={transcript}
            onScroll={(e) => {
              const el = e.currentTarget;
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            }}
          >
            {task ? (
              <>
                <article>
                  <h3>You · {task.mode}</h3>
                  <div className="plain">{task.prompt}</div>
                </article>
                {task.entries.map((entry, i) => (
                  <Message
                    key={i}
                    entry={entry}
                    live={live && task.status === "Running"}
                    decide={decide}
                  />
                ))}
                <div className="context" role="status">
                  {task.status}
                  {task.usage &&
                    ` · ${task.usage.inputTokens} in / ${task.usage.outputTokens} out · $${task.usage.cost.toFixed(4)}`}
                </div>
              </>
            ) : (
              <>
                <h2>Start a task</h2>
                <p>Describe what you want to do in this workspace.</p>
              </>
            )}
          </main>
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <label htmlFor="prompt">New task</label>
            <textarea
              id="prompt"
              ref={input}
              value={text}
              rows={3}
              maxLength={20_000}
              placeholder="Describe a task…"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <div className="row">
              <select
                aria-label="Task mode"
                value={busy ? current.mode : mode}
                disabled={busy}
                onChange={(e) => setModeOverride(e.target.value as Mode)}
              >
                <option value="plan">Plan</option>
                <option value="act">Act</option>
              </select>
              {busy ? (
                <button
                  type="button"
                  className="secondary"
                  disabled={current?.status === "Canceling"}
                  onClick={() => {
                    dispatch({ type: "cancel" });
                    host.postMessage({ type: "cancel" });
                  }}
                >
                  Cancel active task
                </button>
              ) : (
                <button type="submit" disabled={!settings || !text.trim()}>
                  Send
                </button>
              )}
            </div>
          </form>
        </>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
