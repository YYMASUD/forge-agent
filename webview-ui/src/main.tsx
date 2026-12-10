import { memo, useEffect, useReducer, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Markdown from "react-markdown";
import highlight from "rehype-highlight";
import { getPreset } from "../../src/providers/presets";
import type {
  ExtensionToWebview,
  ImageAttachment,
  Mode,
  SavedTask,
  SidebarSettings,
  WebviewToExtension,
  WorkspaceFolder,
} from "../../src/shared/types";
import { maxImageBytes, maxImagesPerTask, maxTotalImageBytes } from "../../src/shared/types";
import { Settings } from "./Settings";
import { session, type Entry } from "./session";
import "./style.css";

declare function acquireVsCodeApi(): { postMessage(message: WebviewToExtension): void };
const host = acquireVsCodeApi();
type Page = "chat" | "settings" | "history";

type DraftImage = ImageAttachment & { preview: string };
const allowedImageTypes: readonly string[] = ["image/png", "image/jpeg", "image/webp"];

function readImage(file: File): Promise<DraftImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("That image could not be read."));
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      const comma = url.indexOf(",");
      const header = /^data:([^;]+);base64$/u.exec(url.slice(0, comma));
      if (comma < 0 || !header) {
        reject(new Error("That image could not be read."));
        return;
      }
      if (!allowedImageTypes.includes(header[1])) {
        reject(new Error("Attach PNG, JPEG, or WebP images only."));
        return;
      }
      resolve({
        mediaType: header[1] as ImageAttachment["mediaType"],
        dataBase64: url.slice(comma + 1),
        ...(file.name ? { name: file.name.slice(0, 128) } : {}),
        preview: url,
      });
    };
    reader.readAsDataURL(file);
  });
}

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
  const [drafts, setDrafts] = useState<DraftImage[]>([]);
  const [folders, setFolders] = useState<WorkspaceFolder[]>([]);
  const [folder, setFolder] = useState<string>();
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
    setDrafts([]);
    requestAnimationFrame(() => input.current?.focus());
  }
  async function attach(files: File[]) {
    const images = files.filter((file) => allowedImageTypes.includes(file.type));
    if (files.length && !images.length) {
      setNotice("Attach PNG, JPEG, or WebP images only.");
      return;
    }
    const room = maxImagesPerTask - drafts.length;
    if (room <= 0) {
      setNotice(`Attach up to ${maxImagesPerTask} images per task.`);
      return;
    }
    try {
      const added: DraftImage[] = [];
      for (const file of images.slice(0, room)) {
        if (file.size > maxImageBytes) {
          throw new Error("Each image must be no larger than 5 MB.");
        }
        added.push(await readImage(file));
      }
      const total = [...drafts, ...added].reduce(
        (n, image) => n + image.dataBase64.length * 0.75,
        0,
      );
      if (total > maxTotalImageBytes) {
        throw new Error("Attached images are larger than the 10 MB total limit.");
      }
      setDrafts((current) => [...current, ...added]);
      setNotice("");
      requestAnimationFrame(() => input.current?.focus());
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "That image could not be attached.");
    }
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
        case "workspace":
          setFolders(msg.folders);
          setFolder(msg.active || msg.folders[0]?.name);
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
    const images = drafts.map(({ mediaType, dataBase64, name }) => ({
      mediaType,
      dataBase64,
      ...(name ? { name } : {}),
    }));
    dispatch({
      type: "start",
      prompt,
      mode,
      modelLabel,
      images: drafts.map(({ preview, name }) => ({ preview, ...(name ? { name } : {}) })),
    });
    setModeOverride(undefined);
    setText("");
    setDrafts([]);
    host.postMessage({
      type: "newTask",
      text: prompt,
      mode,
      ...(images.length ? { images } : {}),
      ...(folder ? { folder } : {}),
    });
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
                  {task.images && task.images.length > 0 && (
                    <div className="attachments">
                      {task.images.map((image, i) => (
                        <img
                          key={i}
                          src={image.preview}
                          alt={image.name ?? `Attachment ${i + 1}`}
                        />
                      ))}
                    </div>
                  )}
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
            onDragOver={(e) => {
              if (!busy && e.dataTransfer.types.includes("Files")) e.preventDefault();
            }}
            onDrop={(e) => {
              if (busy) return;
              const files = Array.from(e.dataTransfer.files);
              if (files.length) {
                e.preventDefault();
                void attach(files);
              }
            }}
          >
            <label htmlFor="prompt">New task</label>
            {drafts.length > 0 && (
              <div className="attachments" aria-label="Attached images">
                {drafts.map((image, index) => (
                  <figure key={index}>
                    <img src={image.preview} alt={image.name ?? `Attachment ${index + 1}`} />
                    <button
                      type="button"
                      className="remove"
                      aria-label={`Remove ${image.name ?? `attachment ${index + 1}`}`}
                      disabled={busy}
                      onClick={() => setDrafts((current) => current.filter((_, i) => i !== index))}
                    >
                      ×
                    </button>
                  </figure>
                ))}
              </div>
            )}
            <textarea
              id="prompt"
              ref={input}
              value={text}
              rows={3}
              maxLength={20_000}
              placeholder="Describe a task…"
              onChange={(e) => setText(e.target.value)}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files).filter((file) =>
                  file.type.startsWith("image/"),
                );
                if (files.length) {
                  e.preventDefault();
                  void attach(files);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <div className="row">
              <input
                id="forge-images"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  void attach(files);
                }}
              />
              <button
                type="button"
                className="secondary"
                disabled={busy || drafts.length >= maxImagesPerTask}
                onClick={() => document.getElementById("forge-images")?.click()}
              >
                Attach images
              </button>
              {folders.length > 1 && (
                <select
                  aria-label="Workspace folder"
                  value={folder ?? folders[0]?.name}
                  disabled={busy}
                  onChange={(e) => setFolder(e.target.value)}
                >
                  {folders.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                    </option>
                  ))}
                </select>
              )}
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
