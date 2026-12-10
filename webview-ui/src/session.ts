import type { ExtensionToWebview, Mode } from "../../src/shared/types";

type Event = Exclude<
  ExtensionToWebview,
  { type: "navigate" | "settings" | "history" | "workspace" }
>;
export type Entry =
  | { type: "assistant"; text: string }
  | (Extract<Event, { type: "toolRequest" }> & { decision?: "Approved" | "Denied" })
  | Extract<Event, { type: "toolResult" | "error" | "done" }>;

export interface Task {
  prompt: string;
  mode: Mode;
  modelLabel: string;
  status: "Running" | "Canceling" | "Finished";
  entries: Entry[];
  usage?: Extract<Event, { type: "usage" }>;
  images?: { preview: string; name?: string }[];
}

export type Action =
  | Event
  | ({ type: "start" } & Pick<Task, "prompt" | "mode" | "modelLabel"> & {
        images?: Task["images"];
      })
  | { type: "cancel" }
  | { type: "decide"; id: string; approved: boolean };

export function session(tasks: Task[], action: Action): Task[] {
  if (action.type === "start") {
    const { prompt, mode, modelLabel, images } = action;
    return [
      ...tasks,
      {
        prompt,
        mode,
        modelLabel,
        status: "Running",
        entries: [],
        ...(images?.length ? { images } : {}),
      },
    ];
  }
  const current = tasks.at(-1);
  if (!current || current.status === "Finished") return tasks;
  const task = { ...current };
  switch (action.type) {
    case "assistantStart":
      task.entries = [...task.entries, { type: "assistant", text: "" }];
      break;
    case "token": {
      const last = task.entries.at(-1);
      task.entries =
        last?.type === "assistant"
          ? [...task.entries.slice(0, -1), { type: "assistant", text: last.text + action.text }]
          : [...task.entries, { type: "assistant", text: action.text }];
      break;
    }
    case "assistantEnd":
      return tasks;
    case "cancel":
      task.status = "Canceling";
      break;
    case "decide":
      task.entries = task.entries.map((entry) =>
        entry.type === "toolRequest" && entry.id === action.id
          ? { ...entry, decision: action.approved ? "Approved" : "Denied" }
          : entry,
      );
      break;
    case "usage":
      task.usage = action;
      break;
    case "done":
      task.status = "Finished";
      task.entries = [...task.entries, action];
      break;
    default:
      task.entries = [...task.entries, action];
  }
  return [...tasks.slice(0, -1), task];
}
