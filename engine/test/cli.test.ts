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

test("carapace check reads fresh release metadata without downloading, generating, or changing updater state", async () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-carapace-check-"));
  const home = join(work, "carapace");
  const trees = join(work, "trees");
  const bin = join(home, "bin", "carapace");
  const state = join(home, "state.json");
  const requests: string[] = [];
  let latest = "1.10.0";
  let duringCheck: (() => void) | undefined;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      const { pathname, origin } = new URL(request.url);
      requests.push(pathname);
      duringCheck?.();
      if (pathname !== "/latest" || !latest) return new Response(null, { status: 503 });
      const arch = process.arch === "arm64" ? "arm64" : "amd64";
      const assets = [`darwin_${arch}.tar.gz`, "checksums.txt"].map((suffix) => ({
        name: `carapace-bin_${latest}_${suffix}`, size: 100, browser_download_url: `${origin}/${suffix}`,
      }));
      return Response.json({ tag_name: `v${latest}`, assets });
    },
  });
  const env = { ...pinnedEnv(work), FIGXIT_CARAPACE_HOME: home, FIGXIT_CARAPACE_SPECS: trees, FIGXIT_CARAPACE_RELEASE: new URL("/latest", server.url).href };
  const check = async () => {
    const proc = Bun.spawn([process.execPath, cli, "carapace", "check", "--json"], { env, stdout: "pipe", stderr: "pipe" });
    const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code, out, err };
  };
  try {
    expect(await check()).toMatchObject({ code: 1, err: expect.stringContaining("not downloaded") });
    expect(requests).toEqual([]);
    mkdirSync(join(home, "bin"), { recursive: true });
    mkdirSync(trees);
    writeFileSync(join(trees, "fixture.json"), "{}");
    const script = '#!/bin/sh\nexit 1\n';
    writeFileSync(bin, script, { mode: 0o755 });
    const cached = JSON.stringify({ version: "1.9.0", latest: "1.9.0", checkedAt: Date.now(), commands: 42 });
    writeFileSync(state, cached);
    const available = await check();
    expect(available.code).toBe(0);
    expect(JSON.parse(available.out)).toEqual({ version: "1.9.0", latest, updateAvailable: true });
    expect(readFileSync(state, "utf8")).toBe(cached);
    latest = "";
    expect(await check()).toMatchObject({ code: 1, err: expect.stringContaining("HTTP 503") });
    latest = "1.10.0";
    const updated = JSON.stringify({ version: latest, commands: 47 });
    duringCheck = () => writeFileSync(state, updated);
    const current = await check();
    expect(current.code).toBe(0);
    expect(JSON.parse(current.out)).toEqual({ version: latest, latest, updateAvailable: false });
    expect(requests).toEqual(["/latest", "/latest", "/latest"]);
    expect(readFileSync(state, "utf8")).toBe(updated);
    expect(readFileSync(join(trees, "fixture.json"), "utf8")).toBe("{}");
    expect(readFileSync(bin, "utf8")).toBe(script);
  } finally {
    server.stop(true);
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

test("tldr check compares the live English pages checksum without installing or recording a check", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-tldr-check-"));
  try {
    const home = join(work, "tldr");
    const env = { ...pinnedEnv(work), FIGXIT_TLDR_HOME: home };
    const installed = "a".repeat(64);
    const changed = "b".repeat(64);
    const date = "2026-03-14";
    const transport = join(work, "tldr-release.js");
    const log = join(work, "requests");
    const release = "https://api.github.com/repos/tldr-pages/tldr/releases/latest";
    const sums = "https://fixture.invalid/tldr.sha256sums";
    writeFileSync(transport, `
      import { appendFileSync } from "node:fs";
      globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        appendFileSync(${JSON.stringify(log)}, request.url + "\\n");
        if (request.url === ${JSON.stringify(release)} && request.headers.get("cache-control")?.includes("no-cache")) {
          const assets = ["tldr-pages.en.zip", "tldr.sha256sums"].map(name => ({
            name, size: 100, updated_at: "${date}T12:34:56Z", browser_download_url: "https://fixture.invalid/" + name,
          }));
          return Response.json({ assets });
        }
        if (request.url === ${JSON.stringify(sums)}) return new Response(process.env.FIXTURE_SUM + "  tldr-pages.en.zip\\n");
        throw new Error("Unexpected request: " + request.url);
      };
    `);
    const check = (sum: string, json = true) => {
      writeFileSync(log, "");
      const r = Bun.spawnSync([process.execPath, "--preload", transport, cli, "tldr", "check", ...(json ? ["--json"] : [])], {
        env: { ...env, FIXTURE_SUM: sum },
      });
      return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString(), requests: readFileSync(log, "utf8") };
    };
    expect(check(changed)).toMatchObject({ code: 1, out: "", err: expect.stringMatching(/not (installed|downloaded)/i), requests: "" });
    mkdirSync(home);
    const state = JSON.stringify({ sha256: installed, latest: installed, updated: date, checkedAt: Date.now() });
    writeFileSync(join(home, "state.json"), state);
    const pages = '{"ls":[["List files","ls"]]}';
    writeFileSync(join(home, "pages.json"), pages);
    const requests = `${release}\n${sums}\n`;
    for (const [sum, updateAvailable] of [[changed, true], [installed, false]] as const) {
      const r = check(sum);
      expect(r).toMatchObject({ code: 0, requests });
      expect(JSON.parse(r.out)).toEqual({ version: date, latest: date, revision: installed, updateAvailable });
      const human = check(sum, false);
      expect(human).toMatchObject({ code: 0, requests });
      expect(human.out).toContain(date);
      expect(human.out).toContain(updateAvailable ? "available" : "up to date");
    }
    expect(check("invalid")).toMatchObject({ code: 1, out: "", err: expect.stringContaining("checksum"), requests });
    expect(readFileSync(join(home, "state.json"), "utf8")).toBe(state);
    expect(readFileSync(join(home, "pages.json"), "utf8")).toBe(pages);
    const extras = Bun.spawnSync([process.execPath, cli, "extras", "--json"], { env });
    expect(extras.exitCode).toBe(0);
    const rows: { name: string; revision?: string }[] = JSON.parse(extras.stdout.toString());
    expect(rows.filter(row => row.revision !== undefined).map(row => [row.name, row.revision])).toEqual([["tldr", installed]]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
