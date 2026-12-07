import { Database, type Statement } from "bun:sqlite";
import { statSync } from "node:fs";
import { atuinPaths } from "./paths";
import { historySegments } from "./tokenize";

export interface Entry {
  words: string[];
  cwd: string;
  ts: number;
  weight: number;
}

export interface TokenStat {
  score: number;
  count: number;
  local: number;
}

const DAY = 86_400_000;
const MAX_COMMAND = 400;
const READ_HISTORY = "select command, cwd, timestamp / 1000000 as ms, exit from history where deleted_at is null and timestamp >= (? + 1) * 1000000 order by timestamp";

interface HistoryRow {
  command: string;
  cwd: string;
  ms: number;
  exit: number;
}

interface OpenHistory {
  db: Database;
  rows: Statement<HistoryRow, [number]>;
  path: string;
  dev: number;
  ino: number;
}

function openHistory(paths: string[]): OpenHistory | null {
  for (const path of paths) {
    let db: Database | undefined;
    try {
      const file = statSync(path, { throwIfNoEntry: false });
      if (!file?.isFile()) continue;
      db = new Database(path, { readonly: true });
      // Preparing the ranking query checks the schema without reading any commands.
      const rows = db.query<HistoryRow, [number]>(READ_HISTORY);
      return { db, rows, path, dev: file.dev, ino: file.ino };
    } catch {
      db?.close();
    }
  }
  return null;
}

export function atuinDb(env?: Record<string, string | undefined>, home?: string): string | null {
  const opened = openHistory(atuinPaths(env, home));
  opened?.db.close();
  return opened?.path ?? null;
}

export function exitWeight(exit: number): number {
  if (exit === 0 || exit === -1) return 1;
  if (exit === 127) return 0;
  return 0.6;
}

export class History {
  entries: Entry[] = [];
  private byCommand = new Map<string, Entry[]>();
  private lastMs = 0;
  private lastRefresh = 0;
  private opened: OpenHistory | null = null;
  get source(): string | null { return this.opened?.path ?? null; }

  constructor(private path?: string) {}

  add(command: string, cwd: string, ts: number, exit: number) {
    const weight = exitWeight(exit);
    if (weight === 0 || command.length > MAX_COMMAND) return;
    for (const words of historySegments(command)) {
      const entry = { words, cwd, ts, weight };
      this.entries.push(entry);
      const list = this.byCommand.get(words[0]!);
      if (list) list.push(entry);
      else this.byCommand.set(words[0]!, [entry]);
    }
  }

  private disconnect() {
    this.opened?.db.close();
    this.opened = null;
    this.entries.length = 0;
    this.byCommand.clear();
    this.lastMs = 0;
  }

  refresh(minInterval = 2000) {
    const now = Date.now();
    if (now - this.lastRefresh < minInterval) return;
    this.lastRefresh = now;
    try {
      if (this.opened) {
        const file = statSync(this.opened.path, { throwIfNoEntry: false });
        if (file?.dev !== this.opened.dev || file.ino !== this.opened.ino) this.disconnect();
      }
      this.opened ??= openHistory(this.path ? [this.path] : atuinPaths());
      if (!this.opened) return;
      for (const row of this.opened.rows.all(this.lastMs)) {
        this.add(row.command, row.cwd, row.ms, row.exit);
        if (row.ms > this.lastMs) this.lastMs = row.ms;
      }
    } catch {
      this.disconnect();
    }
  }

  nextTokens(words: string[], cwd: string, root: string | null, now = Date.now()): Map<string, TokenStat> {
    const stats = new Map<string, TokenStat>();
    const depth = words.length;
    const pool = depth === 0 ? this.entries : (this.byCommand.get(words[0]!) ?? []);
    outer: for (const entry of pool) {
      if (entry.words.length <= depth) continue;
      for (let i = 1; i < depth; i++) {
        if (entry.words[i] !== words[i]) continue outer;
      }
      const token = entry.words[depth]!;
      const local = entry.cwd === cwd;
      const place = local ? 6 : root && entry.cwd.startsWith(root) ? 3 : 1;
      const recency = 0.2 + 0.8 * Math.pow(2, -(now - entry.ts) / (45 * DAY));
      const stat = stats.get(token);
      const score = place * recency * entry.weight;
      if (stat) {
        stat.score += score;
        stat.count++;
        if (local) stat.local++;
      } else {
        stats.set(token, { score, count: 1, local: local ? 1 : 0 });
      }
    }
    return stats;
  }
}
