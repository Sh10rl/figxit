import { accessSync, constants, existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { version } from "../package.json";
import { carapaceStatus, checkCarapaceUpdate, installCarapace, removeCarapace, updateCarapace } from "./carapace";
import { atuinDb } from "./history";
import { appPath, atuinPaths, bundlePath, carapaceHome, ENGINE_SOCK, fileProblem, HELPER_SOCK, specsDir, tldrHome, userAliasesFile, userSpecsDir } from "./paths";
import { checkTldrUpdate, installTldr, removeTldr, tldrStatus } from "./tldr";

const HELP = `figxit ${version}

Usage:
  figxit init zsh    Print the lines that load figxit in zsh. Also: init bash, init fish
  figxit start       Start the popup helper and the engine
  figxit open        Show the menu bar icon and open Settings
  figxit stop        Stop them
  figxit doctor      Check the installation
  figxit extras      List the extra completions you can download, like aws, carapace and tldr
  figxit extras add aws     Download one. Also: extras remove aws
  figxit carapace check     Check for a new carapace without installing it
  figxit carapace update    Check for a new carapace now and write its completions again
  figxit tldr check [--json]  Check for new tldr pages without installing them
  figxit --version   Print the version
`;

async function reachable(path: string): Promise<boolean> {
  try {
    const socket = await Bun.connect({ unix: path, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

async function accessibility(): Promise<boolean | null> {
  return new Promise((resolve) => {
    let reply = "";
    const timer = setTimeout(() => resolve(null), 300);
    Bun.connect({
      unix: HELPER_SOCK,
      socket: {
        open(socket) {
          socket.write('{"cmd":"accessibility"}\n');
        },
        data(socket, chunk) {
          reply += chunk.toString();
          if (!reply.includes("\n")) return;
          clearTimeout(timer);
          socket.end();
          try {
            const trusted = JSON.parse(reply).axTrusted;
            resolve(typeof trusted === "boolean" ? trusted : null);
          } catch {
            resolve(null);
          }
        },
      },
    }).catch(() => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}

function accessDetail(allowed: boolean, splitSeen: boolean): string {
  if (allowed) return "allowed, the popup works in split panes (Cmd+D) and editor terminals";
  const hidden = "not allowed, the popup stays hidden in split panes (Cmd+D) and editor terminals";
  return splitSeen ? `${hidden}. One was used: open Figxit Setup and click Allow… on Panes and editors` : `${hidden}, optional`;
}

const SHELLS: Record<string, { file: string; lines: string[]; setup: string; reload: string }> = {
  zsh: {
    file: "shell/zsh/figxit.zsh",
    lines: ['source "$FIGXIT_APP/Contents/Resources/shell/zsh/figxit.zsh"'],
    setup: 'add to ~/.zshrc: eval "$(figxit init zsh)"',
    reload: "exec zsh",
  },
  bash: {
    file: "shell/bash/figxit.bash",
    lines: ['source "$FIGXIT_APP/Contents/Resources/shell/bash/figxit.bash"'],
    setup: 'add to ~/.bashrc: eval "$(figxit init bash)"',
    reload: "exec bash",
  },
  fish: {
    file: "shell/fish/figxit.fish",
    lines: ['source "$FIGXIT_APP/Contents/Resources/shell/fish/figxit.fish"'],
    setup: "add to ~/.config/fish/conf.d/figxit.fish: figxit init fish | source",
    reload: "exec fish",
  },
};

const RC: Record<string, string[]> = {
  zsh: [".zshrc"],
  bash: [".bashrc", ".bash_profile", ".bash_login", ".profile"],
  fish: [".config/fish/conf.d/figxit.fish", ".config/fish/config.fish"],
};

const MINIMUM: Record<string, number> = { bash: 5, fish: 4 };

function loginPath(): string {
  try {
    return userInfo().shell || process.env.SHELL || "/bin/zsh";
  } catch {
    return process.env.SHELL ?? "/bin/zsh";
  }
}

function loginShell(): string {
  const name = loginPath().split("/").pop() ?? "";
  return SHELLS[name] ? name : "zsh";
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function shellVersion(path: string): string {
  try {
    return /\d+\.\d+(\.\d+)?/.exec(Bun.spawnSync([path, "--version"], { stderr: "ignore" }).stdout.toString())?.[0] ?? "";
  } catch {
    return "";
  }
}

function findShell(name: string): { path: string; version: string; old: boolean; newer?: string } | null {
  const dirs = `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`.split(":").filter(Boolean);
  const login = loginShell() === name && loginPath().endsWith(`/${name}`) ? [loginPath()] : [];
  const seen = new Set<string>();
  const found = [...login, ...dirs.map((dir) => join(dir, name))].filter((path) => {
    if (!executable(path)) return false;
    const real = realpathSync(path);
    return !seen.has(real) && Boolean(seen.add(real));
  });
  if (found.length === 0) return null;
  const meets = (path: string) => {
    const major = parseInt(shellVersion(path));
    return !MINIMUM[name] || Number.isNaN(major) || major >= MINIMUM[name]!;
  };
  const path = login.length && found[0] === login[0] ? found[0]! : (found.find(meets) ?? found[0]!);
  const old = !meets(path);
  return { path, version: shellVersion(path), old, newer: old ? found.find((other) => other !== path && meets(other)) : undefined };
}

function shellRows(short: boolean): [boolean | null, string, string][] {
  const rows: [boolean | null, string, string][] = [];
  for (const name of Object.keys(SHELLS)) {
    const shell = findShell(name);
    if (!shell) continue;
    const place = shell.version ? `${shell.version} at ${shell.path}` : shell.path;
    if (shell.old) {
      const fix = shell.newer ? `switch to ${shellVersion(shell.newer)} at ${shell.newer} with chsh -s ${shell.newer}` : `${name} ${MINIMUM[name]} or later is needed`;
      rows.push([loginShell() === name ? null : false, name, `${place}, too old, ${fix}`]);
      continue;
    }
    const file = RC[name]!.find((rc) => {
      try {
        return readFileSync(join(homedir(), rc), "utf8").toLowerCase().includes("figxit");
      } catch {
        return false;
      }
    });
    rows.push([file !== undefined, name, file ? `${place}, ${short ? "loaded from" : "set up in"} ~/${file}` : short ? place : `${place}, not set up, ${SHELLS[name]!.setup}`]);
  }
  return rows;
}

function init(shell: string | undefined): number {
  const entry = shell ? SHELLS[shell] : undefined;
  if (!entry) {
    console.error("figxit init: give one of zsh, bash, fish. For example: figxit init zsh");
    return 1;
  }
  const app = bundlePath() ?? appPath();
  if (!app || !existsSync(join(app, "Contents/Resources", entry.file))) {
    console.error("figxit init: Figxit.app with its shell files was not found. Run make build first.");
    return 1;
  }
  console.log(shell === "fish" ? `set -gx FIGXIT_APP ${JSON.stringify(app)}` : `export FIGXIT_APP=${JSON.stringify(app)}`);
  for (const line of entry.lines) console.log(line);
  return 0;
}

async function start(): Promise<number> {
  if (await reachable(HELPER_SOCK)) {
    console.log("figxit is running");
    return 0;
  }
  const app = appPath();
  if (!app) {
    console.error("figxit start: Figxit.app was not found");
    return 1;
  }
  Bun.spawnSync(["open", "-g", app]);
  for (let attempt = 0; attempt < 30; attempt++) {
    await Bun.sleep(100);
    if (await reachable(HELPER_SOCK)) {
      console.log("figxit started");
      return 0;
    }
  }
  console.error("figxit start: the helper did not start");
  return 1;
}

async function open(): Promise<number> {
  try {
    const socket = await Bun.connect({ unix: HELPER_SOCK, socket: { data() {} } });
    socket.write('{"cmd":"open"}\n');
    await Bun.sleep(100);
    socket.end();
    console.log("figxit is running, Settings is open");
    return 0;
  } catch {}
  const app = appPath();
  if (!app) {
    console.error("figxit open: Figxit.app was not found");
    return 1;
  }
  return Bun.spawnSync(["open", app, "--args", "--show-menu-bar"]).exitCode;
}

async function stop(): Promise<number> {
  try {
    const socket = await Bun.connect({ unix: HELPER_SOCK, socket: { data() {} } });
    socket.write('{"cmd":"quit"}\n');
    await Bun.sleep(100);
    socket.end();
  } catch {
    console.log("figxit is not running");
    return 0;
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    await Bun.sleep(100);
    if (!(await reachable(HELPER_SOCK)) && !(await reachable(ENGINE_SOCK))) break;
  }
  console.log("figxit stopped");
  return 0;
}

function userFileRows(): [boolean, string, string][] {
  const rows: [boolean, string, string][] = [];
  const dir = userSpecsDir();
  let files: string[] = [];
  try {
    files = readdirSync(dir, { recursive: true }).map(String).filter((name) => name.endsWith(".js")).sort().slice(0, 500);
  } catch {}
  if (files.length > 0) {
    const skipped = files.flatMap((name) => {
      const problem = fileProblem(join(dir, name));
      return problem ? [`${name} skipped: ${problem}`] : [];
    });
    const more = skipped.length > 1 ? `, and ${skipped.length - 1} more` : "";
    rows.push(skipped[0] ? [false, "user specs", skipped[0] + more] : [true, "user specs", `${files.length} in ${dir.replace(homedir(), "~")}`]);
  }
  const aliases = userAliasesFile();
  if (existsSync(aliases)) {
    const problem = fileProblem(aliases);
    rows.push(problem ? [false, "user aliases", `skipped: ${problem}`] : [true, "user aliases", aliases.replace(homedir(), "~")]);
  }
  return rows;
}

async function doctor(fromApp: boolean, json: boolean): Promise<number> {
  const app = appPath();
  const specs = specsDir();
  let specCount = 0;
  if (specs) {
    try {
      specCount = (await import(join(specs, "index.js"))).default.length;
    } catch {}
  }
  const engineRunning = await reachable(ENGINE_SOCK);
  let shells = 0;
  let reportedHistory: string | undefined;
  if (engineRunning) {
    const state = dirname(ENGINE_SOCK);
    try { shells = Number(readFileSync(join(state, "shells"), "utf8")) || 0; } catch {}
    try { reportedHistory = readFileSync(join(state, "history"), "utf8").replace(/\n$/, ""); } catch {}
  }
  const login = SHELLS[loginShell()]!;
  const atuin = reportedHistory === undefined ? atuinDb() : reportedHistory || null;
  const historyDetail = atuin ?? (reportedHistory === "" ? "no readable history database reported by the running engine"
    : `no readable history database in ${atuinPaths().map((path) => path.replace(homedir(), "~")).join(", ")}`);
  const checks: [boolean | null, string, string][] = [
    [app !== null, "app bundle", app ?? "not found"],
    [await reachable(HELPER_SOCK), "popup helper", HELPER_SOCK],
    [engineRunning, "engine", ENGINE_SOCK],
    [specCount > 0, "completion specs", specs ? `${specCount} in ${specs}` : "not found"],
    carapaceCheck(),
    tldrCheck(),
    ...userFileRows(),
    [atuin !== null, "atuin history", historyDetail],
    [shells > 0, "shells connected", shells > 0 ? String(shells) : `none, run ${login.reload} in each open terminal`],
  ];
  const shell: [boolean, string, string][] = [
    [true, "popup position", process.env.TMUX ? "from tmux" : "from the terminal, which must report its cursor position"],
    [
      Boolean(process.env.FIGXIT_APP),
      "shell integration",
      process.env.FIGXIT_APP ? "loaded" : `not loaded, ${login.setup}`,
    ],
  ];
  const tmux = Bun.which("tmux", { PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin` });
  const access = fromApp ? null : await accessibility();
  checks.push(...shellRows(json), [tmux !== null, "tmux", tmux ?? "optional"]);
  const splitSeen = existsSync(join(dirname(HELPER_SOCK), "split-pane"));
  if (access !== null) checks.push([access, "accessibility", accessDetail(access, splitSeen)]);
  if (!fromApp) checks.push(...shell);
  if (json) {
    const optional = new Set(["atuin history", "carapace", "tldr", "tmux", ...(splitSeen ? [] : ["accessibility"]), ...Object.keys(SHELLS)]);
    console.log(JSON.stringify(checks.map(([ok, name, detail]) => ({ level: ok ? "ok" : ok !== null && optional.has(name) ? "off" : "bad", name, detail }))));
    return 0;
  }
  for (const [ok, name, detail] of checks) console.log(`${ok ? "ok  " : "--  "} ${name.padEnd(18)} ${detail}`);
  return checks.slice(0, 1).every(([ok]) => ok) ? 0 : 1;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

function commandCount(commands: number): string {
  return `${commands.toLocaleString("en-US")} ${commands === 1 ? "command" : "commands"}`;
}

async function extrasCommand(args: string[]): Promise<number> {
  const { addExtra, extras, removeExtra } = await import("./extras");
  const [action, name] = args;
  if (action === "add" || action === "remove") {
    if (!name) {
      console.error(`Usage: figxit extras ${action} <name>`);
      return 1;
    }
    let error: string | null = null;
    if (name === "carapace") {
      if (action === "add") error = await installCarapace();
      else removeCarapace();
    } else if (name === "tldr") {
      if (action === "add") error = await installTldr();
      else removeTldr();
    } else {
      error = action === "add" ? await addExtra(name) : removeExtra(name);
    }
    if (error) console.error(`figxit: ${error}`);
    return error ? 1 : 0;
  }
  const carapace = carapaceStatus();
  const tldr = tldrStatus();
  const coverage = !carapace.installed ? "It offers completions for about 1,000 commands."
    : carapace.commands > 0 ? `This installation covers ${commandCount(carapace.commands)}.`
    : "This installation has no recorded command count.";
  const list: { name: string; title: string; state: string; bytes: number; size: number; note?: string; info?: string; revision?: string }[] = [
    ...extras(),
    {
      name: "carapace",
      title: "carapace",
      state: !carapace.installed ? "missing" : carapace.latest && carapace.latest !== carapace.version ? "outdated" : "installed",
      bytes: carapace.bytes,
      size: carapace.size,
      note: carapace.installed && carapace.version ? `v${carapace.version}` : undefined,
      info: `Figxit uses carapace when its built-in suggestions are incomplete. ${coverage}`,
    },
    {
      name: "tldr",
      title: "tldr",
      state: !tldr.installed ? "missing" : tldr.outdated ? "outdated" : "installed",
      bytes: tldr.bytes,
      size: tldr.size,
      note: tldr.updated ? `Pages of ${tldr.updated}` : undefined,
      revision: tldr.revision ?? undefined,
      info: `When Figxit finds nothing to complete, it shows examples from tldr-pages (CC BY 4.0). ${
        tldr.pages > 0 ? `This download covers ${commandCount(tldr.pages)}.` : "The English pages cover about 7,000 commands."
      }`,
    },
  ];
  if (action === "--json") {
    const { brandIcon, ICONS } = await import("./brands");
    const fallback = (name: string) => (name === "tldr" ? ICONS.example : { icon: "sf:cloud.fill", tint: name === "az" ? "0078D4" : "FF9900" });
    const rows = list.map(({ name, title, state, bytes, size, note, info, revision }) => ({ name, title, state, bytes, size, note, info, revision, ...(brandIcon(name) ?? fallback(name)) }));
    console.log(JSON.stringify(rows));
    return 0;
  }
  for (const extra of list) {
    console.log(`${extra.name.padEnd(8)} ${extra.state.padEnd(10)} ${megabytes(extra.bytes)} download, ${megabytes(extra.size)} on disk  ${extra.title}`);
  }
  return 0;
}

function carapaceCheck(): [boolean | null, string, string] {
  const { installed, version, commands } = carapaceStatus();
  const coverage = commands > 0 ? `Generated completions for ${commandCount(commands)}` : "No generated completions recorded";
  return [installed, "carapace", installed ? `${version ? `v${version} · ` : ""}${coverage}. Installed in ${carapaceHome()}` : "optional, figxit extras add carapace"];
}

function tldrCheck(): [boolean | null, string, string] {
  const { installed, updated, pages } = tldrStatus();
  return [installed, "tldr", installed ? `${commandCount(pages)}, pages of ${updated ?? "an unknown date"}. Installed in ${tldrHome()}` : "optional, figxit extras add tldr"];
}

async function carapaceCommand(args: string[]): Promise<number> {
  if (args[0] === "check") {
    try {
      const result = await checkCarapaceUpdate();
      console.log(args.includes("--json") ? JSON.stringify(result) : result.updateAvailable
        ? `carapace v${result.latest} is available${result.version ? ` (installed: v${result.version})` : ""}.`
        : `carapace v${result.version} is up to date.`);
      return 0;
    } catch (error) {
      console.error(`figxit: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }
  if (args[0] !== "update") {
    console.error("Usage: figxit carapace check [--json] | figxit carapace update");
    return 1;
  }
  if (!carapaceStatus().installed) {
    console.error("figxit: carapace is not downloaded. Run figxit extras add carapace");
    return 1;
  }
  const error = await updateCarapace(Date.now(), true);
  if (error) console.error(`figxit: ${error}`);
  return error ? 1 : 0;
}

async function tldrCommand(args: string[]): Promise<number> {
  if (args[0] !== "check" || args.length > 2 || (args.length === 2 && args[1] !== "--json")) {
    console.error("Usage: figxit tldr check [--json]");
    return 1;
  }
  try {
    const result = await checkTldrUpdate();
    console.log(args[1] === "--json" ? JSON.stringify(result) : result.updateAvailable
      ? `Updated tldr pages dated ${result.latest} are available${result.version ? ` (installed: ${result.version})` : ""}.`
      : `The tldr pages are up to date (${result.latest}).`);
    return 0;
  } catch (error) {
    console.error(`figxit: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const [command, argument] = process.argv.slice(2);
switch (command) {
  case "daemon":
    await (await import("./daemon")).daemon();
    break;
  case "bridge":
    await (await import("./bridge")).bridge(process.argv.slice(3));
    break;
  case "init":
    process.exit(init(argument));
  case "start":
    process.exit(await start());
  case "open":
    process.exit(await open());
  case "stop":
    process.exit(await stop());
  case "extras":
    process.exit(await extrasCommand(process.argv.slice(3)));
  case "carapace":
    process.exit(await carapaceCommand(process.argv.slice(3)));
  case "tldr":
    process.exit(await tldrCommand(process.argv.slice(3)));
  case "doctor":
    process.exit(await doctor(process.argv.includes("--app"), process.argv.includes("--json")));
  case "--version":
  case "-v":
  case "version":
    console.log(version);
    process.exit(0);
  default:
    console.log(HELP);
    process.exit(command === undefined || command === "help" || command === "--help" ? 0 : 1);
}
