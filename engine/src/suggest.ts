import { expandCommandWords, type Aliases } from "./aliases";
import { ICONS, type Icon } from "./brands";
import { CARAPACE_GENERATOR } from "./carapace";
import { escapePath, fileCandidates, lookup, pathExists, queryHead, suffixCandidates, type GenContext, type Lookup, type SuffixGlob } from "./generators";
import type { History } from "./history";
import { projectCandidates, repoRoot, type Candidate } from "./sources";
import { commandIcon, emit, list, loadSpec, locate, toCandidate, type Emitted, type Spec, type TemplateFilter } from "./specs";
import { tldrExamples } from "./tldr";
import { commandWords, keyword, RESERVED, scan } from "./tokenize";
import { CAUTION, cautious } from "./verbs";

export interface Suggestion {
  items: Candidate[];
  remove: number;
  tokenStart: number;
  lead?: number;
}

export interface Result {
  now: Suggestion | null;
  more: Promise<Suggestion | null> | null;
}

const MAX_ITEMS = 40;
const MAX_TOKEN = 48;
const UNSAFE = /['"`$\\*?<>!{}\[\]]/;
const SHELL = /['"`$\\*?<>!{}\[\];&|()\n]/;
const BARE = /[\s#]/;
// `.`, `..`, `../../` and the like: every shell user knows them, so they are never a row.
const DOTS = /^(\.\.?\/)*\.\.?\/?$/;
const OPTION_VALUE = /^(--?[^\s=]+)=/;
const SECRET =
  /(key|token|secret|passwd|password|pass|pwd|pw|auth|bearer|credential)s?(?![a-z])[\w.-]*[=:]|:\/\/[^\/@\s]+:[^@\s]+@|^(gh[pousr]_|github_pat_|sk-|xox[abprs]-|AKIA|eyJ)|^[A-Za-z0-9+_=-]{32,}$/i;
const SECRET_FLAG = /^(-[pua]|--?(password|passwd|pass|token|secret|key|apikey|api-key|auth|bearer|user))$/i;

export function secretLike(token: string, previous?: string): boolean {
  return SECRET.test(token) || (previous !== undefined && SECRET_FLAG.test(previous));
}
const EMPTY: Result = { now: null, more: null };
const FOLDS: Record<string, string> = {
  "\u00b5": "μ", "ß": "ss", "ŉ": "ʼn", "ſ": "s", "\u0345": "ι", "ς": "σ", "ϐ": "β", "ϑ": "θ", "ϕ": "φ", "ϖ": "π", "ϰ": "κ", "ϱ": "ρ", "ϵ": "ε",
  "և": "եւ", "ᲀ": "в", "ᲁ": "д", "ᲂ": "о", "ᲃ": "с", "ᲄ": "т", "ᲅ": "т", "ᲆ": "ъ", "ᲇ": "ѣ", "ᲈ": "ꙋ", "ẚ": "aʾ",
  "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st", "ﬓ": "մն", "ﬔ": "մե", "ﬕ": "մի", "ﬖ": "վն", "ﬗ": "մխ",
};
const UNFOLDED = new RegExp(`[${Object.keys(FOLDS).join("")}]`, "g");
const DECOMPOSE = /[\u1e9b\u1f80-\u1fff]/;
const ASCII = /^[\x00-\x7f]*$/;

function fold(name: string): string {
  if (ASCII.test(name)) return name.toLowerCase();
  const lower = name.normalize("NFC").toLowerCase();
  return (DECOMPOSE.test(lower) ? lower.normalize("NFD") : lower).replace(UNFOLDED, (c) => FOLDS[c]!).normalize("NFC");
}

export function matchScore(label: string, prefix: string): number {
  if (prefix === "") return 1;
  const name = label.normalize("NFC");
  const typed = prefix.normalize("NFC");
  const a = fold(name);
  const b = fold(typed);
  if (a.startsWith(b)) return name.startsWith(typed) ? 1 : 0.9;
  const coverage = b.length / a.length;
  if (a.includes(b)) return 0.4 + 0.1 * coverage;
  let index = 0;
  for (const c of a) {
    if (c === b[index]) index++;
    if (index === b.length) return 0.15 + 0.1 * coverage;
  }
  return 0;
}

/**
 * Score of `label` for a mistyped `prefix`: a swapped, missing, extra or wrong letter against the
 * start of the label. One mistake from 3 letters, two from 6. Below every score of matchScore.
 */
export function typoScore(label: string, prefix: string): number {
  const typed = prefix.toLowerCase();
  const allowed = typed.length >= 6 ? 2 : typed.length >= 3 ? 1 : 0;
  if (allowed === 0) return 0;
  const word = label.toLowerCase();
  let best = allowed + 1;
  for (let length = Math.max(1, typed.length - allowed); length <= Math.min(word.length, typed.length + allowed); length++) {
    best = Math.min(best, editDistance(typed, word.slice(0, length)));
  }
  return best <= allowed ? 0.1 / (best + 1) : 0;
}

// Optimal string alignment distance: insertions, deletions, substitutions and adjacent swaps.
function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = value;
    }
  }
  return rows[a.length]![b.length]!;
}

function pathLike(token: string): boolean {
  return token.includes("/") || token.startsWith(".") || token.startsWith("~");
}

function suffixGlob(word: string, raw: string): SuffixGlob | null {
  const star = word.indexOf("*");
  if (star < 0) return null;
  const head = word.slice(0, star);
  const tail = word.slice(star);
  if (SHELL.test(head) || /^-|^[^/]*[:=]/.test(head) || /[\x00-\x1f\x7f]/.test(raw)) return null;
  if (head.startsWith("~") && !raw.startsWith("~/")) return null;
  if (!/^\*(?:\.[\p{L}\p{M}\p{N}_+-]*)?$/u.test(tail) || !raw.endsWith(tail)) return null;
  // scan already rejected an open quote. A quoted star has a closing quote in this tail.
  const rawStar = raw.length - tail.length;
  if (raw[rawStar - 1] === "\\") return null;
  return { head, suffix: tail.slice(1), insertHead: raw.slice(0, rawStar + 1) };
}

// A path named before && can be the result of a command that hasn't run yet.
function addLinePaths(files: Candidate[], segments: string[][], prefix: string, foldersOnly: boolean, addNew: boolean) {
  const slash = prefix.lastIndexOf("/") + 1;
  const dir = prefix.slice(0, slash);
  const base = fold(prefix.slice(slash));
  const mentions = new Map<string, { label: string; score: number }>();
  for (let s = segments.length - 2; s >= 0; s--) {
    const words = commandWords(segments[s]!);
    for (let i = words.length - 1; i > 0; i--) {
      const word = words[i]!;
      if (word === prefix || !word.startsWith(dir) || !pathLike(word)) continue;
      if (/^-|^[^/]*[:=]|[\x00-\x1f\x7f]/.test(word) || SHELL.test(word) || secretLike(word, words[i - 1])) continue;
      if (word[slash] === "." && base.length < 2) continue;
      if (!fold(word.slice(slash)).startsWith(base)) continue;
      const key = word.replace(/\/$/, "");
      if (!mentions.has(key)) mentions.set(key, { label: word, score: 1 + 1 / (mentions.size + 1) });
    }
  }
  if (!mentions.size) return;
  // Keep the disk entry's type and insertion text, including the slash on a real directory.
  for (const file of files) {
    const key = file.label.replace(/\/$/, "");
    const mention = mentions.get(key);
    if (!mention) continue;
    file.score = mention.score;
    mentions.delete(key);
  }
  if (!addNew) return;
  for (const { label, score } of mentions.values()) {
    const folder = label.endsWith("/");
    if (foldersOnly && !folder) continue;
    files.push({ label, score, detail: "path from this line", insert: escapePath(label) + (folder ? "" : " "), ...(folder ? ICONS.folder : ICONS.file) });
  }
}

// Fig's filterTemplateSuggestions gets the files as { name, type } and returns the ones to keep,
// each with an optional priority (50 is the default) that moves it up or down.
function templateFilter(filters: TemplateFilter[]): ((files: Candidate[]) => Candidate[]) | undefined {
  if (filters.length === 0) return undefined;
  return (files) => {
    for (const filter of filters) {
      const given = files.map((file) => ({ name: file.label, type: file.icon === ICONS.folder.icon ? ("folder" as const) : ("file" as const), file }));
      let kept: unknown;
      try {
        kept = filter(given);
      } catch {
        continue;
      }
      if (!Array.isArray(kept)) continue;
      files = kept.flatMap((entry: { file?: Candidate; priority?: unknown } | null) => {
        if (!entry?.file) return [];
        return [typeof entry.priority === "number" ? { ...entry.file, score: entry.file.score + (entry.priority - 50) / 100 } : entry.file];
      });
    }
    return files;
  };
}

function iconFor(label: string, depth: number, command: string | undefined): Icon {
  if (depth === 0) return commandIcon(label) ?? (label === "make" ? ICONS.target : ICONS.command);
  if (label.startsWith("-")) return ICONS.flag;
  if (pathLike(label)) return label.endsWith("/") ? ICONS.folder : ICONS.file;
  return commandIcon(command) ?? ICONS.history;
}

const COMMAND = /^[\w.+-]+$/;

function commandDetail(name: string, aliases?: Aliases, expanded?: string[]): string {
  if (aliases?.get(name) === undefined) return "command";
  const words = expanded ?? expandCommandWords([name], aliases);
  if ((words.length === 1 && words[0] === name) ||
      words.some((word, i) => /[\x00-\x1f\x7f]/.test(word) || secretLike(word, words[i - 1]))) return "alias";
  return `alias → ${words.map((word) => word ? escapePath(word) : "''").join(" ")}`;
}

function runRow(label: string, detail: string): Candidate {
  return { label, detail, score: 0, icon: "sf:return", tint: "3A3A3C", run: true };
}

export async function suggest(
  buffer: string,
  cursor: number,
  cwd: string,
  history: History,
  now = Date.now(),
  aliases?: Aliases,
): Promise<Result> {
  const result = await completions(buffer, cursor, cwd, history, now, aliases);
  // When Figxit finds nothing, the command's tldr examples fill the list.
  const fallback = (list: Suggestion | null) => list ?? examples(buffer, cursor, aliases);
  return result.more ? { now: result.now, more: result.more.then(fallback) } : { now: fallback(result.now), more: null };
}

function examples(buffer: string, cursor: number, aliases?: Aliases): Suggestion | null {
  const after = buffer[cursor];
  if (after !== undefined && after !== " " && after !== "\n") return null;
  const parsed = scan(buffer.slice(0, cursor));
  if (parsed.quoted) return null;
  const words = commandWords(parsed.segments[parsed.segments.length - 1]!);
  const lead = words.length === 0;
  if (lead && (!COMMAND.test(parsed.prefix) || keyword(parsed.prefix))) return null;
  const typed = lead ? [parsed.prefix] : words;
  const commandAliases = lead && buffer.slice(parsed.tokenStart, cursor) !== parsed.prefix ? undefined : aliases;
  const expanded = expandCommandWords(typed, commandAliases);
  const rows = tldrExamples(expanded, lead ? "" : parsed.prefix, expanded.length - typed.length, lead);
  if (rows.length === 0) return null;
  if (lead) {
    const run = runRow(parsed.prefix, commandDetail(parsed.prefix, commandAliases, expanded));
    return { items: [run, ...rows].slice(0, MAX_ITEMS), remove: 0, tokenStart: cursor, lead: 1 };
  }
  return { items: rows.slice(0, MAX_ITEMS), remove: cursor - parsed.tokenStart, tokenStart: parsed.tokenStart };
}

async function completions(
  buffer: string,
  cursor: number,
  cwd: string,
  history: History,
  now: number,
  aliases?: Aliases,
): Promise<Result> {
  const base = await inside(await complete(buffer, cursor, cwd, history, now, aliases), buffer, cursor, cwd, history, now, aliases);
  const head = buffer.slice(0, cursor);
  if (cursor !== buffer.length || !COMMAND.test(head) || keyword(head) || (aliases?.get(head) === undefined && !(await loadSpec(head)))) return base;

  const next = await complete(`${head} `, cursor + 1, cwd, history, now, aliases);
  const ahead = (list: Suggestion | null): Suggestion | null => {
    const rows = (list?.items ?? [])
      .filter((item) => item.pick && !item.run && !item.label.startsWith("-"))
      .filter((item) => item.icon !== ICONS.folder.icon && item.icon !== ICONS.file.icon)
      .map((item) => ({ ...item, insert: ` ${item.insert ?? `${item.label} `}` }));
    if (rows.length === 0) return null;
    const run = runRow(head, commandDetail(head, aliases));
    return { items: [run, ...rows].slice(0, MAX_ITEMS), remove: 0, tokenStart: cursor, lead: 1 };
  };
  const first = ahead(next.now);
  if (first) return { now: first, more: next.more ? next.more.then((list) => ahead(list) ?? first) : null };
  if (!next.more) return base;
  return {
    now: base.now,
    more: next.more.then(async (list) => ahead(list) ?? (base.more ? await base.more : base.now)),
  };
}

async function inside(
  base: Result,
  buffer: string,
  cursor: number,
  cwd: string,
  history: History,
  now: number,
  aliases?: Aliases,
): Promise<Result> {
  const named = (list: Suggestion | null): number => {
    if (!list) return -1;
    const token = buffer.slice(list.tokenStart, cursor);
    if (token === "") return -1;
    return list.items.findIndex((item) => item.icon === ICONS.folder.icon && item.insert === `${token}/`);
  };
  let next: Promise<Result> | null = null;
  const merge = async (list: Suggestion | null, wait: boolean): Promise<Suggestion | null> => {
    const at = named(list);
    if (!list || at < 0) return list;
    next ??= complete(`${buffer.slice(0, cursor)}/${buffer.slice(cursor)}`, cursor + 1, cwd, history, now, aliases);
    const found = await next;
    const inner = (wait && found.more ? await found.more : null) ?? found.now;
    if (!inner) return list;
    const rest = list.items.filter((item, index) => index !== at && !item.run);
    const runs = inner.items.filter((item) => item.run);
    const below = inner.items.filter((item) => !item.run);
    return { ...list, items: [...runs, ...rest, ...below].slice(0, MAX_ITEMS) };
  };
  const first = await merge(base.now, false);
  if (base.more) return { now: first, more: base.more.then((list) => merge(list, true)) };
  const pending = next !== null && (await (next as Promise<Result>)).more !== null;
  return { now: first, more: pending ? merge(base.now, true) : null };
}

function specOf(command: string | undefined): Promise<Spec | null> {
  return !command || command.includes("/") ? Promise.resolve(null) : loadSpec(command);
}

async function complete(
  buffer: string,
  cursor: number,
  cwd: string,
  history: History,
  now: number,
  aliases?: Aliases,
): Promise<Result> {
  const after = buffer[cursor];
  if (after !== undefined && after !== " " && after !== "\n") return EMPTY;

  const parsed = scan(buffer.slice(0, cursor));
  if (parsed.quoted) return EMPTY;
  const segment = parsed.segments[parsed.segments.length - 1]!;
  const words = commandWords(segment);
  const prefix = parsed.prefix;
  const depth = words.length;
  if (depth === 0 && prefix === "") return EMPTY;
  let glob: SuffixGlob | null = null;
  if (UNSAFE.test(prefix)) {
    if (!depth || (segment !== words && segment.slice(0, segment.length - depth).includes("noglob"))) return EMPTY;
    glob = suffixGlob(prefix, buffer.slice(parsed.tokenStart, cursor));
    if (!glob) return EMPTY;
  }

  const expanded = expandCommandWords(words, aliases);
  const expandedSpec = await specOf(expanded[0]);
  const typedSpec = expandedSpec || expanded === words ? null : await specOf(words[0]);
  const effectiveWords = typedSpec ? words : expanded;
  const command = effectiveWords[0];
  const spec = expandedSpec ?? typedSpec;
  const project = projectCandidates(effectiveWords, prefix, cwd, spec !== null);
  // With no spec, an explicit local path is enough to complete files (e.g. shfmt ./).
  const pathWithoutSpec = !spec && !!command && /^(?:\.{1,2}|~)?\//.test(prefix) && !project.authoritative && project.candidates.length === 0;
  // `--opt=value`: complete the value as the option's argument, then put `--opt=` back in front.
  const equals = spec ? OPTION_VALUE.exec(prefix) : null;
  const optionHead = equals?.[0] ?? "";
  const valuePrefix = prefix.slice(optionHead.length);
  const valueWords = equals ? [...effectiveWords, equals[1]!] : effectiveWords;
  let position = spec ? await locate(spec, valueWords, cwd) : null;
  if (equals) position = position?.optionArg ? { ...position, optionArg: { ...position.optionArg, isOptional: false } } : null;
  if (position?.repeated && prefix === "" && !list<Spec>(position.arg?.generators).some((g) => !g.template)) {
    // A command like mv still needs its destination after the variadic sources.
    const args = position.node.args;
    const next: Spec | undefined = Array.isArray(args) ? args[args.indexOf(position.arg) + 1] : undefined;
    if (!next || next.isOptional) return EMPTY;
    position.arg = next;
  }
  const emitted: Emitted | null = position ? emit(position, valuePrefix) : null;
  if (glob) {
    if (project.authoritative || !(pathWithoutSpec || emitted?.templates.has("filepaths"))) return EMPTY;
    const items = suffixCandidates(glob, cwd, MAX_ITEMS);
    return items.length ? { now: { items, remove: cursor - parsed.tokenStart, tokenStart: parsed.tokenStart }, more: null } : EMPTY;
  }
  const stats = history.nextTokens(words, cwd, repoRoot(cwd), now);
  const headAliases = depth === 0 && aliases && buffer.slice(parsed.tokenStart, cursor) === prefix ? aliases : undefined;
  const known = depth === 0 && prefix !== "" && !prefix.includes("/") && !keyword(prefix) &&
    (headAliases?.get(prefix) !== undefined || (await loadSpec(prefix)) !== null);
  const covered = project.authoritative || spec !== null;
  const brand = commandIcon(command) ?? ICONS.command;

  let files: Candidate[] | undefined;
  const slots: { found: Lookup; head: string; filtered: boolean }[] = [];
  if (emitted && !project.authoritative) {
    if (emitted.templates.size > 0) {
      const foldersOnly = !emitted.templates.has("filepaths");
      const keep = templateFilter(emitted.filters);
      files = fileCandidates(valuePrefix, cwd, foldersOnly, matchScore, keep);
      // A spec that filters its files gets no extra paths from the line, only a lift for the kept ones.
      if (parsed.segments.length > 1 && valuePrefix !== "") addLinePaths(files, parsed.segments, valuePrefix, foldersOnly, !keep);
    }
    if (project.candidates.length === 0) {
      const plain = ![...valueWords, valuePrefix].some((word) => SHELL.test(word) || BARE.test(word));
      const ctx: GenContext = { tokens: [...valueWords, valuePrefix], cwd, prefix: valuePrefix, plain };
      for (const generator of emitted.generators) {
        const input = generator === CARAPACE_GENERATOR && optionHead ? { ...ctx, optionHead } : ctx;
        slots.push({ found: lookup(generator, input, now), head: queryHead(generator, valuePrefix), filtered: generator.filtered === true });
      }
    }
  } else if (pathWithoutSpec) {
    files = fileCandidates(prefix, cwd, false, matchScore);
  }

  const assemble = (dynamic: { item: unknown; head: string; filtered: boolean }[]): Suggestion | null => {
    const merged = new Map<string, Candidate>();
    const add = (candidate: Candidate | null) => {
      if (candidate && !DOTS.test(candidate.label) && !merged.has(candidate.label)) merged.set(candidate.label, { ...candidate });
    };
    const pick = (candidate: Candidate) => add({ ...candidate, pick: true });
    const pickValue = (candidate: Candidate) => pick(withHead(candidate, optionHead));
    project.candidates.forEach(pick);
    emitted?.statics.forEach(pickValue);
    for (const { item, head, filtered } of dynamic) {
      const candidate = toCandidate(item as never, brand, "suggestion");
      if (!candidate) continue;
      if (filtered) candidate.matched = true;
      if (candidate.icon === ICONS.folder.icon || candidate.icon === ICONS.file.icon) {
        const dotted = candidate.label.startsWith(".") && !candidate.label.startsWith("../");
        const typed = valuePrefix.slice(head.length);
        if (dotted && (!typed.startsWith(".") || typed.length < 2)) continue;
        candidate.score = Math.min(candidate.score, 0.65);
        const text = candidate.insert ?? `${candidate.label} `;
        if (!/[\\'"]/.test(text)) {
          const body = text.endsWith(" ") ? text.slice(0, -1) : text;
          candidate.insert = escapePath(body) + text.slice(body.length);
        }
      } else if (cautious(candidate.label)) {
        candidate.tint = CAUTION;
      }
      if (head !== "") {
        if (candidate.label === "../" && !/^(\.\.\/)+$/.test(head)) continue;
        if (candidate.insert === undefined && UNSAFE.test(candidate.label)) continue;
        candidate.insert = escapePath(head) + (candidate.insert ?? `${candidate.label} `);
        candidate.label = head + candidate.label;
        candidate.aliases = candidate.aliases?.map((name) => head + name);
      }
      pickValue(candidate);
    }
    files?.forEach(pickValue);

    const claimed = new Set<string>();
    for (const candidate of merged.values()) {
      for (const name of candidate.aliases ?? [candidate.label]) {
        const stat = stats.get(name);
        if (!stat || claimed.has(name)) continue;
        claimed.add(name);
        candidate.score += stat.score;
        if (stat.local > 0 || stat.count > 1) candidate.likely = true;
      }
    }

    for (const [token, stat] of stats) {
      if (claimed.has(token) || project.authoritative) continue;
      if (covered && stat.local === 0) continue;
      if (token.length > MAX_TOKEN || SHELL.test(token) || BARE.test(token)) continue;
      if (secretLike(token, words[depth - 1])) continue;
      if (token.startsWith("-") !== prefix.startsWith("-")) continue;
      if (pathLike(token) && stat.local === 0) continue;
      if (depth === 0 && (stat.count < 2 || RESERVED.has(token))) continue;
      add({
        label: token,
        detail: depth === 0 ? "command" : "history",
        pick: depth === 0,
        score: stat.score,
        ...iconFor(token, depth, command),
      });
    }

    let exact: Candidate | undefined;
    const word = prefix.normalize("NFC");
    const folded = fold(prefix);
    if (prefix !== "") {
      for (const candidate of merged.values()) {
        if (candidate.label.normalize("NFC") === word || candidate.aliases?.includes(prefix)) {
          exact = candidate;
          break;
        }
      }
    }
    const here = /(^|\/)\.\.?$/.test(prefix);
    if (!exact && (known || here)) exact = { label: prefix, detail: "", score: 0 };
    if (!exact && prefix.endsWith("/")) {
      for (const candidate of merged.values()) {
        const path = candidate.icon === ICONS.folder.icon || candidate.icon === ICONS.file.icon;
        if (path && candidate.label.startsWith(prefix)) {
          exact = { label: prefix, detail: "", score: 0 };
          break;
        }
      }
    }

    let items: Candidate[] = [];
    let prefixed = false;
    const matches = new Map<Candidate, number>();
    for (const candidate of merged.values()) {
      if (candidate === exact) continue;
      if (depth === 0 && candidate.label !== prefix && fold(candidate.label) === folded) continue;
      if (candidate.insert === undefined && (candidate.label === prefix || UNSAFE.test(candidate.label))) continue;
      let match = candidate.matched ? 1 : matchScore(candidate.label, prefix);
      for (const name of candidate.aliases ?? []) match = Math.max(match, matchScore(name, prefix));
      if (match === 0 || (depth === 0 && match < 0.9)) continue;
      const item = { ...candidate, score: candidate.score * match };
      if (match >= 0.9) prefixed = true;
      matches.set(item, match);
      items.push(item);
    }
    const own = [folded, `${folded}/`];
    const sibling = (item: Candidate) => (item.icon === ICONS.folder.icon || item.icon === ICONS.file.icon) && !own.includes(fold(item.label));
    if (!exact && valuePrefix !== "" && items.some(sibling) && pathExists(valuePrefix, cwd)) exact = { label: prefix, detail: "", score: 0 };
    if (prefix !== "" && (prefixed || exact)) items = items.filter((item) => matches.get(item)! >= 0.9);
    // List near misses like `stauts` for `status` without automatically highlighting one.
    if (items.length === 0 && !exact && !pathLike(prefix)) {
      const near: [Candidate, number][] = [];
      for (const candidate of merged.values()) {
        if (candidate.insert === undefined && UNSAFE.test(candidate.label)) continue;
        let typo = typoScore(candidate.label, prefix);
        for (const name of candidate.aliases ?? []) typo = Math.max(typo, 0.9 * typoScore(name, prefix));
        if (typo > 0) near.push([candidate, typo]);
      }
      // Only the fewest mistakes: one wrong letter in `status` should not also bring `stash`.
      const best = Math.max(0, ...near.map(([, typo]) => typo));
      for (const [candidate, typo] of near) {
        if (typo >= best * 0.9) items.push({ ...candidate, score: candidate.score * typo, pick: false, likely: false });
      }
    }
    if (items.length === 0) return null;

    items.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
    if (exact && !exact.hold && !DOTS.test(prefix)) {
      items.unshift(runRow(prefix, depth === 0 ? commandDetail(prefix, headAliases) : "Run"));
    }
    return { items: items.slice(0, MAX_ITEMS), remove: cursor - parsed.tokenStart, tokenStart: parsed.tokenStart };
  };

  const tagged = (items: unknown[], slot: { head: string; filtered: boolean }) =>
    items.map((item) => ({ item, head: slot.head, filtered: slot.filtered }));
  const cached = slots.flatMap((slot) => tagged(slot.found.value ?? [], slot));
  const pending = slots.some((slot) => slot.found.refresh);
  return {
    now: assemble(cached),
    more: pending
      ? Promise.all(
          slots.map(async (slot) => tagged(await (slot.found.refresh ?? slot.found.value ?? []), slot)),
        ).then((lists) => assemble(lists.flat()))
      : null,
  };
}

function withHead(candidate: Candidate, head: string): Candidate {
  if (head === "") return candidate;
  return {
    ...candidate,
    label: head + candidate.label,
    aliases: candidate.aliases?.map((name) => head + name),
    insert: head + (candidate.insert ?? `${candidate.label} `),
  };
}
