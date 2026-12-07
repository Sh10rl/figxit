import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { figxit } from "../src/figxit/figxit";
import { pinnedEnv } from "./env";

const cli = join(import.meta.dir, "../src/main.ts");

test("open launches the app with the menu bar recovery flag and preserves launch failures", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-open-"));
  try {
    const app = join(work, "App With Spaces.app");
    const args = join(work, "args");
    mkdirSync(app);
    writeFileSync(join(work, "open"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$OPEN_ARGS"\nexit "$OPEN_EXIT"\n', { mode: 0o755 });
    for (const code of [0, 1]) {
      const result = Bun.spawnSync([process.execPath, cli, "open"], {
        env: { ...process.env, FIGXIT_APP: app, FIGXIT_HELPER_SOCK: join(work, "none.sock"), PATH: work, OPEN_ARGS: args, OPEN_EXIT: String(code) },
        stdout: "pipe", stderr: "pipe",
      });
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(code);
      expect(readFileSync(args, "utf8")).toBe(`${app}\n--args\n--show-menu-bar\n`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("open asks a running app to show its icon and Settings instead of relaunching it", async () => {
  const work = mkdtempSync("/tmp/fx");
  const received: string[] = [];
  const server = Bun.listen({
    unix: join(work, "h.sock"),
    socket: { data(_, chunk) { received.push(chunk.toString()); } },
  });
  try {
    writeFileSync(join(work, "open"), "#!/bin/sh\nexit 9\n", { mode: 0o755 });
    const run = Bun.spawn([process.execPath, cli, "open"], {
      env: { ...process.env, FIGXIT_HELPER_SOCK: join(work, "h.sock"), PATH: work },
      stdout: "pipe", stderr: "pipe",
    });
    expect(await run.exited).toBe(0);
    expect(received.join("")).toBe('{"cmd":"open"}\n');
  } finally {
    server.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
});

test("help and completions expose the open command", () => {
  const result = Bun.spawnSync([process.execPath, cli, "--help"], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("figxit open");
  expect(figxit.subcommands?.some((command) => command.name === "open")).toBe(true);
});

test("doctor says which user spec it skips and why", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-doctor-"));
  try {
    const specs = join(work, "specs");
    mkdirSync(join(specs, "open"), { recursive: true, mode: 0o755 });
    writeFileSync(join(specs, "good.js"), "export default {};\n", { mode: 0o644 });
    writeFileSync(join(specs, "open/tool.js"), "export default {};\n", { mode: 0o644 });
    chmodSync(join(specs, "open"), 0o777);
    writeFileSync(join(work, "aliases"), "k=kubectl\n", { mode: 0o644 });
    const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], {
      env: { ...process.env, FIGXIT_USER_SPECS: specs, FIGXIT_USER_ALIASES: join(work, "aliases"), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdout: "pipe", stderr: "pipe",
    });
    const rows = JSON.parse(result.stdout.toString()).filter((row: { name: string }) => row.name.startsWith("user "));
    expect(rows).toEqual([
      { level: "bad", name: "user specs", detail: `open/tool.js skipped: ${realpathSync(join(specs, "open"))} is writable by everyone` },
      { level: "ok", name: "user aliases", detail: join(work, "aliases") },
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("carapace help distinguishes estimated coverage from the installed command count", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-extra-help-"));
  try {
    const home = join(work, "carapace");
    const env = { ...pinnedEnv(work), FIGXIT_CARAPACE_HOME: home, FIGXIT_CARAPACE_SPECS: join(work, "trees") };
    const row = () => {
      const r = Bun.spawnSync([process.execPath, cli, "extras", "--json"], { env });
      expect(r.exitCode).toBe(0);
      return JSON.parse(r.stdout.toString()).find((item: { name: string }) => item.name === "carapace");
    };
    const missing = row();
    const usage = "Figxit uses carapace when its built-in suggestions are incomplete.";
    expect(missing.info).toBe(`${usage} It offers completions for about 1,000 commands.`);
    expect(missing.note).toBeUndefined();
    mkdirSync(join(home, "bin"), { recursive: true });
    writeFileSync(join(home, "bin/carapace"), "", { mode: 0o755 });
    for (const [commands, count] of [[undefined, null], [0, null], [1, "1 command"], [1005, "1,005 commands"]] as const) {
      writeFileSync(join(home, "state.json"), JSON.stringify({ version: "1.8.6", commands }));
      const ready = row();
      expect(ready.note).toBe("v1.8.6");
      expect(ready.info).toBe(`${usage} ${count ? `This installation covers ${count}.` : "This installation has no recorded command count."}`);
      const r = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], { env });
      expect(r.exitCode).toBe(0);
      const checks: { name: string; detail: string }[] = JSON.parse(r.stdout.toString());
      expect(checks.find((item) => item.name === "carapace")?.detail).toContain(count ? `Generated completions for ${count}.` : "No generated completions recorded.");
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("doctor reports the running engine's Atuin database even when invoked with another configuration", async () => {
  const work = mkdtempSync("/tmp/fx");
  const path = join(work, "history.db");
  const db = new Database(path, { create: true });
  db.run("create table history(command text, cwd text, timestamp integer, exit integer, deleted_at integer)");
  db.close();
  const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
  const boot = `import { daemon } from ${JSON.stringify(join(import.meta.dir, "../src/daemon.ts"))}; await daemon(); console.log("ready")`;
  const child = Bun.spawn([process.execPath, "-e", boot], {
    env: { ...env, FIGXIT_ATUIN_DB: path }, stdout: "pipe", stderr: "inherit",
  });
  try {
    const output = child.stdout.getReader();
    expect(new TextDecoder().decode((await output.read()).value).trim()).toBe("ready");
    output.releaseLock();
    const r = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], { env });
    expect(r.exitCode).toBe(0);
    const rows: { name: string; detail: string; level: string }[] = JSON.parse(r.stdout.toString());
    expect(rows.find((item) => item.name === "atuin history")).toMatchObject({ detail: path, level: "ok" });
  } finally {
    child.kill();
    await child.exited;
    rmSync(work, { recursive: true, force: true });
  }
});
