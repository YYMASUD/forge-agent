import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { SavedTask } from "../shared/types";

const MAX_RECORDS = 50;
const key = (value: string) => createHash("sha256").update(value).digest("hex");
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

// Published names are immutable and never reused. A prune/delete based on an
// old directory listing therefore cannot unlink a replacement for the same ID.
interface Entry {
  name: string;
  idKey: string;
  revision: bigint;
  timestamp: number;
}

function partition(entries: Entry[]) {
  const latest = new Map<string, Entry>();
  const discard: Entry[] = [];
  for (const entry of entries) {
    const old = latest.get(entry.idKey);
    if (
      !old ||
      old.revision < entry.revision ||
      (old.revision === entry.revision && old.name < entry.name)
    ) {
      latest.set(entry.idKey, entry);
      if (old) discard.push(old);
    } else {
      discard.push(entry);
    }
  }
  const sorted = [...latest.values()].sort(
    (a, b) => b.timestamp - a.timestamp || a.idKey.localeCompare(b.idKey),
  );
  discard.push(...sorted.splice(MAX_RECORDS));
  return { keep: sorted, discard };
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function id(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Explicitly project fields on both read and write: transcripts and tool payloads do not belong here.
function record(value: unknown): SavedTask {
  if (
    !object(value) ||
    !id(value.id) ||
    (value.mode !== "plan" && value.mode !== "act") ||
    !count(value.timestamp) ||
    typeof value.prompt !== "string" ||
    typeof value.summary !== "string" ||
    typeof value.modelLabel !== "string" ||
    !Array.isArray(value.checkpoints) ||
    !value.checkpoints.every(id)
  ) {
    throw new Error("Invalid task history record");
  }
  const usage = value.usage;
  let validatedUsage: SavedTask["usage"];
  if (usage !== undefined) {
    if (
      !object(usage) ||
      !count(usage.inputTokens) ||
      !count(usage.outputTokens) ||
      typeof usage.cost !== "number" ||
      !Number.isFinite(usage.cost) ||
      usage.cost < 0
    ) {
      throw new Error("Invalid task history usage");
    }
    validatedUsage = {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cost: usage.cost,
    };
  }
  return {
    id: value.id,
    mode: value.mode,
    timestamp: value.timestamp,
    prompt: value.prompt.slice(0, 8192),
    summary: value.summary.slice(0, 8192),
    modelLabel: value.modelLabel.slice(0, 256),
    checkpoints: value.checkpoints.slice(-100),
    ...(validatedUsage && { usage: validatedUsage }),
  };
}

export class History {
  private readonly dir: string;

  constructor(storagePath: string, root: string | string[]) {
    const roots = (Array.isArray(root) ? root : [root])
      .map((item) => resolve(item))
      .sort()
      .join("\n");
    this.dir = join(resolve(storagePath), "history", key(roots));
  }

  private async entries(): Promise<Entry[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (error) {
      if (missing(error)) return [];
      throw error;
    }
    const entries: Entry[] = [];
    for (const name of names) {
      const match = /^([a-f0-9]{64})\.(\d+)\.[a-f0-9-]{36}\.(\d+)\.json$/.exec(name);
      if (match) {
        entries.push({
          name,
          idKey: match[1],
          revision: BigInt(match[2]),
          timestamp: Number(match[3]),
        });
      }
    }
    return entries;
  }

  async list(): Promise<SavedTask[]> {
    const { keep } = partition(await this.entries());
    const tasks = await Promise.all(
      keep.map(async (entry) => {
        try {
          const item = record(JSON.parse(await readFile(join(this.dir, entry.name), "utf8")));
          if (key(item.id) !== entry.idKey || item.timestamp !== entry.timestamp) {
            throw new Error("Invalid task history record");
          }
          return item;
        } catch (error) {
          if (!missing(error)) throw error;
          return undefined; // Deleted or pruned after readdir.
        }
      }),
    );
    return tasks.filter((item): item is SavedTask => item !== undefined);
  }

  async save(task: SavedTask): Promise<void> {
    const item = record(task);
    const idKey = key(item.id);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    // Sequential updates supersede prior versions even when the task timestamp
    // is unchanged. Simultaneous updates at the same revision tie-break by UUID.
    let revision = 1n;
    for (const entry of await this.entries()) {
      if (entry.idKey === idKey && entry.revision >= revision) revision = entry.revision + 1n;
    }
    const nonce = randomUUID();
    const temp = join(this.dir, `${nonce}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(item), { mode: 0o600, flag: "wx" });
      await rename(temp, join(this.dir, `${idKey}.${revision}.${nonce}.${item.timestamp}.json`));
    } finally {
      await rm(temp, { force: true });
    }
    await this.remove(partition(await this.entries()).discard);
  }

  async delete(taskId: string): Promise<void> {
    if (!id(taskId)) throw new Error("Invalid task ID");
    const idKey = key(taskId);
    await this.remove((await this.entries()).filter((entry) => entry.idKey === idKey));
  }

  private async remove(entries: Entry[]): Promise<void> {
    await Promise.all(entries.map(({ name }) => rm(join(this.dir, name), { force: true })));
  }
}
