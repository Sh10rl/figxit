// Examples from tldr-pages (https://tldr.sh) for when Figxit finds nothing to complete.
//
// Figxit downloads the English pages into tldrHome() and never reads or changes the files of a tldr
// client the user installed. The pages are kept as one pages.json: for each command, its examples
// from this system's folder, else from the common one, else from the other system's. Once a day the
// engine compares the published checksum of the pages with the installed one and downloads them
// again when they changed.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ICONS } from "./brands";
import { tldrHome } from "./paths";
import type { Candidate } from "./sources";

const RELEASE_URL = "https://api.github.com/repos/tldr-pages/tldr/releases/latest";
const ARCHIVE = "tldr-pages.en.zip";
const SUMS = "tldr.sha256sums";
const CHECK_EVERY_MS = 86_400_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const PLATFORMS = process.platform === "linux" ? ["linux", "common", "osx"] : ["osx", "common", "linux"];
const NAME = /^[\w@.+-]+$/;
const PLACEHOLDER = /\{\{(.*?)\}\}/g;
/** TLDR alternatives can contain several literal words, e.g. `{{[-al|--all --long]}}`. */
const NAME_CHOICE = /^\[(?:[\w./:@+= -]+\|)+([\w./:@+= -]+)\]$/;
/** A mnemonic letter in a description, like `[c]reate` or `E[x]tract`. */
const MNEMONIC = /(?<=[\p{L}\p{N}])\[([\p{L}\p{N}]+)\]|\[([\p{L}\p{N}]+)\](?=[\p{L}\p{N}])/gu;

/** [description, command with {{placeholders}}] */
type Example = [string, string];

interface State {
  sha256?: string;
  latest?: string;
  bytes?: number;
  updated?: string;
  checkedAt?: number;
  pages?: number;
}

export interface TldrStatus {
  installed: boolean;
  updated: string | null;
  revision: string | null;
  outdated: boolean;
  bytes: number;
  size: number;
  pages: number;
}

function pagesFile(): string {
  return join(tldrHome(), "pages.json");
}

function readState(): State {
  try {
    return JSON.parse(readFileSync(join(tldrHome(), "state.json"), "utf8")) as State;
  } catch {
    return {};
  }
}

function writeState(change: State): State {
  const state = { ...readState(), ...change };
  mkdirSync(tldrHome(), { recursive: true });
  writeFileSync(join(tldrHome(), "state.json"), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

export function tldrStatus(): TldrStatus {
  const state = readState();
  const installed = existsSync(pagesFile());
  let size = 0;
  if (installed) {
    for (const name of readdirSync(tldrHome())) {
      try {
        size += statSync(join(tldrHome(), name)).size;
      } catch {}
    }
  }
  return {
    installed,
    updated: installed ? (state.updated ?? null) : null,
    revision: installed ? (state.sha256 ?? null) : null,
    outdated: installed && state.latest !== undefined && state.latest !== state.sha256,
    bytes: state.bytes ?? 3_500_000,
    size,
    pages: installed ? (state.pages ?? 0) : 0,
  };
}

// ---------------------------------------------------------------------------------------------
// Pages

function plain(text: string): string {
  return text.replace(MNEMONIC, (_, before?: string, after?: string) => before ?? after ?? "").replaceAll("`", "").trim();
}

export function parsePage(markdown: string): Example[] {
  const examples: Example[] = [];
  let description: string | null = null;
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("- ")) description = plain(line.slice(2)).replace(/:$/, "");
    else if (description !== null && line.length > 2 && line.startsWith("`") && line.endsWith("`")) {
      examples.push([description, line.slice(1, -1)]);
      description = null;
    }
  }
  return examples;
}

export interface Rendered {
  text: string;
  /** The placeholders, as [start, length]. */
  dim: [number, number][];
  /** The length of the text that may be inserted: up to the first placeholder. */
  fixed: number;
}

/** An example with its placeholders unwrapped and each short-or-long choice written as the long name. */
export function renderExample(command: string): Rendered {
  let text = "";
  let first = -1;
  let last = 0;
  const dim: [number, number][] = [];
  for (const match of command.matchAll(PLACEHOLDER)) {
    text += command.slice(last, match.index);
    last = match.index + match[0].length;
    const inner = match[1]!;
    const choice = NAME_CHOICE.exec(inner);
    if (choice) {
      text += choice[1]!.trim();
      continue;
    }
    if (first < 0) first = text.length;
    dim.push([text.length, inner.length]);
    text += inner;
  }
  text += command.slice(last);
  return { text, dim, fixed: beforeOpenQuote(text, first < 0 ? text.length : first) };
}

// Inserting `--message "` would leave the line inside a quote: stop before the word the quote opens.
function beforeOpenQuote(text: string, end: number): number {
  let quote = "";
  let word = 0;
  let opened = 0;
  for (let i = 0; i < end; i++) {
    const char = text[i]!;
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
      opened = word;
    } else if (char === " ") {
      word = i + 1;
    }
  }
  return quote ? opened : end;
}

let loaded: { stamp: string; pages: Record<string, Example[]> } | null = null;

export function tldrPage(name: string): Example[] | null {
  if (!NAME.test(name)) return null;
  const file = pagesFile();
  let stamp: string;
  try {
    const stat = statSync(file);
    stamp = `${file}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    loaded = null;
    return null;
  }
  if (loaded?.stamp !== stamp) {
    try {
      // Figxit wrote this file itself in installPages.
      const written = JSON.parse(readFileSync(file, "utf8")) as { pages: Record<string, Example[]> };
      loaded = { stamp, pages: written.pages };
    } catch {
      loaded = null;
      return null;
    }
  }
  return Object.hasOwn(loaded.pages, name) ? loaded.pages[name]! : null;
}

/**
 * Match the expanded command line. `aliasArgs` counts leading arguments supplied by the alias.
 * `lead` means the cursor is still at the command name, so insert a space before the example.
 */
export function tldrExamples(words: string[], prefix: string, aliasArgs: number, lead: boolean): Candidate[] {
  const command = words[0];
  const page = command === undefined ? null : tldrPage(command);
  if (!page) return [];
  const rows: Candidate[] = [];
  const seen = new Set<string>();
  example: for (const [description, raw] of page) {
    const { text, dim, fixed } = renderExample(raw);
    const head = text.slice(0, fixed);
    const tokens = [...head.matchAll(/\S+/g)];
    if (tokens[0]?.[0] !== command) continue;
    let at = 1;
    let options = true;
    for (let i = 1; i < words.length; i++) {
      const word = words[i]!;
      if (word === "--") options = false;
      if (tokens[at]?.[0] === word) {
        at++;
        continue;
      }
      // An example can omit switches supplied by the alias. Keep subcommands, operands and every
      // word typed by the user, and don't offer a suffix that would insert the same switch twice.
      if (i > aliasArgs || !options || !word.startsWith("-") || word === "-" ||
          tokens.some((token, j) => j > at && token[0] === word)) continue example;
    }
    const next = tokens[at];
    if (!lead && (!next || !next[0].startsWith(prefix))) continue;
    const start = next?.index ?? head.length;
    const ends = fixed === text.length || /\s$/.test(head);
    const rest = next ? head.slice(start).trimEnd() + (ends ? " " : "") : "";
    const insert = lead ? ` ${rest}` : rest;
    const label = text.slice(start);
    if (label === "" || insert === prefix || seen.has(label)) continue;
    seen.add(label);
    rows.push({
      label,
      detail: description,
      score: 0,
      insert,
      dim: dim.filter(([at]) => at >= start).map(([at, length]) => [at - start, length]),
      ...ICONS.example,
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Download and daily update

interface Release {
  sha256: string;
  url: string;
  bytes: number;
  updated: string;
}

async function latestRelease(): Promise<Release> {
  const response = await fetch(RELEASE_URL, {
    headers: { Accept: "application/vnd.github+json", "Cache-Control": "no-cache" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`release check failed: HTTP ${response.status}`);
  const { assets = [] } = (await response.json()) as { assets?: { name: string; size: number; updated_at: string; browser_download_url: string }[] };
  const archive = assets.find((asset) => asset.name === ARCHIVE);
  const sums = assets.find((asset) => asset.name === SUMS);
  if (!archive || !sums) throw new Error("the tldr release has no English pages");
  const listed = await fetch(sums.browser_download_url, { headers: { "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(30_000) });
  if (!listed.ok) throw new Error(`checksum download failed: HTTP ${listed.status}`);
  const sha256 = new RegExp(`^([0-9a-f]{64})\\s+${ARCHIVE.replaceAll(".", "\\.")}$`, "m").exec(await listed.text())?.[1];
  if (!sha256) throw new Error(`no checksum for ${ARCHIVE}`);
  return { sha256, url: archive.browser_download_url, bytes: archive.size, updated: archive.updated_at.slice(0, 10) };
}

/** Check the published English archive checksum without downloading pages or advancing the daily timer. */
export async function checkTldrUpdate() {
  const file = pagesFile();
  if (!existsSync(file)) throw new Error("tldr pages are not downloaded. Run figxit extras add tldr");
  const release = await latestRelease();
  if (!existsSync(file)) throw new Error("tldr pages were removed during the check");
  const state = readState();
  return {
    version: state.updated ?? null,
    latest: release.updated,
    revision: state.sha256 ?? null,
    updateAvailable: state.sha256 !== release.sha256,
  };
}

async function installPages(release: Release): Promise<void> {
  const response = await fetch(release.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status}`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (new Bun.CryptoHasher("sha256").update(data).digest("hex") !== release.sha256) {
    throw new Error("download failed: the file does not match its checksum");
  }
  const home = tldrHome();
  mkdirSync(home, { recursive: true });
  const work = mkdtempSync(join(home, ".download-"));
  try {
    writeFileSync(join(work, ARCHIVE), data);
    const unpacked = join(work, "pages");
    const unzip = Bun.spawnSync(["/usr/bin/unzip", "-q", join(work, ARCHIVE), "-d", unpacked], { stderr: "pipe" });
    if (unzip.exitCode !== 0) throw new Error("the archive could not be unpacked");
    const pages: Record<string, Example[]> = {};
    for (const platform of PLATFORMS) {
      let files: string[] = [];
      try {
        files = readdirSync(join(unpacked, platform));
      } catch {}
      for (const file of files) {
        const name = file.slice(0, -3);
        if (!file.endsWith(".md") || Object.hasOwn(pages, name)) continue;
        const examples = parsePage(readFileSync(join(unpacked, platform, file), "utf8"));
        if (examples.length) pages[name] = examples;
      }
    }
    const count = Object.keys(pages).length;
    if (count === 0) throw new Error("the archive has no pages");
    writeFileSync(join(work, "pages.json"), JSON.stringify({ pages }));
    // The pages are CC BY 4.0; their license stays next to them.
    if (existsSync(join(unpacked, "LICENSE.md"))) renameSync(join(unpacked, "LICENSE.md"), join(home, "LICENSE.md"));
    renameSync(join(work, "pages.json"), pagesFile());
    writeState({ sha256: release.sha256, latest: release.sha256, bytes: release.bytes, updated: release.updated, pages: count });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

let running: Promise<string | null> | null = null;

/** Runs one download or update at a time. Returns an error message, or null. */
function exclusive(work: () => Promise<void>): Promise<string | null> {
  running ??= work()
    .then(
      () => null,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )
    .finally(() => {
      running = null;
    });
  return running;
}

export function installTldr(): Promise<string | null> {
  return exclusive(async () => {
    const release = await latestRelease();
    writeState({ checkedAt: Date.now(), latest: release.sha256 });
    await installPages(release);
  });
}

/** Daily: downloads the pages again when their checksum changed. Does nothing before the first download. */
export function updateTldr(now = Date.now()): Promise<string | null> {
  if (!existsSync(pagesFile())) return Promise.resolve(null);
  return exclusive(async () => {
    const state = readState();
    if (now - (state.checkedAt ?? 0) <= CHECK_EVERY_MS) return;
    const release = await latestRelease();
    writeState({ checkedAt: now, latest: release.sha256, bytes: release.bytes });
    if (release.sha256 !== state.sha256) await installPages(release);
  });
}

export function removeTldr(): void {
  rmSync(tldrHome(), { recursive: true, force: true });
  loaded = null;
}
