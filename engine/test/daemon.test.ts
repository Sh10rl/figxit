import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Socket } from "bun";
import { utf16Index } from "../src/daemon";
import { pinnedEnv } from "./env";

const SEP = "\x1f";
const line = (...fields: (string | number)[]) => fields.join(SEP);

function lines(receive: (text: string) => void) {
  const decoder = new TextDecoder();
  let pending = "";
  return (chunk: Uint8Array) => {
    pending += decoder.decode(chunk, { stream: true });
    for (let newline: number; (newline = pending.indexOf("\n")) >= 0; pending = pending.slice(newline + 1)) receive(pending.slice(0, newline));
  };
}

async function until<T>(find: () => T | undefined, ms = 8000): Promise<T | undefined> {
  for (const stop = Date.now() + ms; Date.now() < stop; await Bun.sleep(10)) {
    const found = find();
    if (found !== undefined) return found;
  }
  return undefined;
}

describe("the cursor from the shell", () => {
  test("counts characters, and the engine reads it as a UTF-16 index", () => {
    expect(utf16Index("🎉ab", 3)).toBe(4);
    expect(utf16Index("echo 🎉 && make dep ", 19)).toBe(20);
    expect(utf16Index("üé 日本 x", 6)).toBe(6);
    expect(utf16Index("👨‍👩‍👧 x", 6)).toBe(9);
    expect(utf16Index("e\u0301 x", 3)).toBe(3);
    expect(utf16Index("echo 🎉\nmake dep", 15)).toBe(16);
  });

  test("stays inside the line", () => {
    expect(utf16Index("🎉ab", 99)).toBe(4);
    expect(utf16Index("🎉ab", -1)).toBe(0);
    expect(utf16Index("", 3)).toBe(0);
  });
});

describe("daemon", () => {
  const work = mkdtempSync("/tmp/fx");
  const cwd = join(work, "proj");
  const COL = 41;
  const shown: any[] = [];
  const replies: string[] = [];
  let shell: Socket | undefined;
  let daemon: ReturnType<typeof Bun.spawn> | undefined;
  let helper: ReturnType<typeof Bun.listen> | undefined;
  let helperPeer: Socket | undefined;
  let gates: Bun.Server<undefined>;
  const pending = new Map<string, (values: string[]) => void>();
  const settled = new Set<string>();
  const cases = ["wait", "empty", "exact", "esc", "dismiss", "execute", "hidden", "replace", "switch", "disconnect"];

  async function connectShell() {
    const receive = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q") peer.write(line("C", f[1]!, 5, COL, 120, 30, "") + "\n");
      else replies.push(reply);
    });
    const peer = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => receive(chunk) } });
    peer.write(line("H", process.pid, "", "", `${join(work, "bin")}:${process.env.PATH ?? ""}`, "") + "\n");
    return peer;
  }

  beforeAll(async () => {
    mkdirSync(cwd);
    for (const name of ["日本", "🎉x", "👨‍👩‍👧x", "🇪🇸x", "e\u0301t"]) mkdirSync(join(cwd, name));
    writeFileSync(join(cwd, "Makefile"), "build:\ndeploy:\ndev:\n");
    writeFileSync(join(work, "stopped"), "");
    mkdirSync(join(work, "bin"));
    writeFileSync(join(work, "bin", "zoxide"), "#!/bin/sh\nsleep 0.1\necho /tmp/alpha\necho /tmp/alps\n", { mode: 0o755 });
    const fromEngine = lines((reply) => shown.push(JSON.parse(reply)));
    helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (peer, chunk) => { helperPeer = peer; fromEngine(chunk); } } });
    gates = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const [, name, done] = new URL(request.url).pathname.split("/");
        if (done) {
          settled.add(name!);
          return new Response(null, { status: 204 });
        }
        const { promise, resolve } = Promise.withResolvers<Response>();
        pending.set(name!, (values) => resolve(Response.json(values)));
        return promise;
      },
    });
    mkdirSync(join(work, "user-specs"));
    writeFileSync(join(work, "user-specs/slow-tool.js"), `
      export default { name: "slow-tool", subcommands: ${JSON.stringify(cases)}.map(name => ({
        name, args: { suggestions: name === "exact" ? ["db-backup"] : [], generators: { custom: async () => {
          const url = "http://127.0.0.1:${gates.port}/" + name;
          const values = await (await fetch(url)).json();
          // Signal on the next turn, after the generator result reaches the daemon.
          setImmediate(() => fetch(url + "/done"));
          return values;
        } } }
      })) };
    `);
    const env = {
      ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock"),
      FIGXIT_CARAPACE_HOME: join(work, "carapace"), FIGXIT_CARAPACE_SPECS: join(work, "carapace-specs"),
    };
    daemon = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "daemon", work], { env, stdout: "ignore", stderr: "ignore" });
    for (const stop = Date.now() + 15000; !shell && Date.now() < stop; await Bun.sleep(50)) {
      shell = await connectShell().catch(() => undefined);
    }
  }, 20000);

  afterAll(() => {
    shell?.end();
    daemon?.kill();
    helper?.stop(true);
    gates.stop(true);
    rmSync(work, { recursive: true, force: true });
  });

  function edit(text: string, cursor = [...text].length, peer = shell): number {
    const from = shown.length;
    peer?.write(`${line("E", cursor, cwd, text, "120 30")}\n`);
    return from;
  }

  function type(text: string, cursor = [...text].length, peer = shell): number {
    peer?.write("L\n");
    return edit(text, cursor, peer);
  }

  const show = (from: number) => until(() => shown.slice(from).find((message) => message.cmd === "show"));

  function accept(peer = shell): Promise<string | undefined> {
    const from = replies.length;
    peer?.write("A\n");
    return until(() => replies.slice(from).find((reply) => reply.startsWith(`A${SEP}`)));
  }

  test("Tab inserts a suffix pattern, then a target folder completes", async () => {
    const dir = join(cwd, "receipts");
    mkdirSync(dir);
    for (const name of ["1.jpg", "2.jpg", "3.jpg"]) writeFileSync(join(dir, name), "");
    for (const name of ["发票", "支付记录"]) mkdirSync(join(dir, name));
    const word = "receipts/*";
    expect((await show(type(`mv ${word}`)))?.items.map((i: { label: string }) => i.label)).toEqual(["receipts/*.jpg"]);
    expect(await accept()).toBe(line("A", word.length, "receipts/*.jpg "));
    expect((await show(type("mv receipts/*.jpg ")))?.items.map((i: { label: string }) => i.label)).toContain("receipts/");
    expect((await show(type("mv receipts/*.jpg receipts/发")))?.items[0]?.label).toBe("receipts/发票/");
    expect(await accept()).toBe(line("A", "receipts/发".length, "receipts/发票/"));
  });

  test("only Tab can accept a highlighted mv destination, even after navigating", async () => {
    for (const name of ["invoice-a.pdf", "invoice-b.pdf"]) writeFileSync(join(cwd, name), "");
    const word = "./invoice-";
    const popup = await show(type(`mv ~/photo.jpg ${word}`));
    expect(popup?.items[popup.selected]?.label).toBe("./invoice-a.pdf");
    for (const request of ["R", line("R", 1)]) {
      const at = replies.length;
      shell!.write(request + "\n");
      expect(await until(() => replies.slice(at).find((r) => r.startsWith(`A${SEP}`)))).toBe(line("A", -1, ""));
      if (request === "R") shell!.write(line("K", "down") + "\n");
    }
    expect(await accept()).toBe(line("A", word.length, "./invoice-b.pdf "));
  });

  test("an emoji before the word: the popup completes the word and Tab replaces only the word", async () => {
    const message = await show(type("echo 🎉 && make dep"));
    expect(message?.items.map((item: any) => item.label)).toEqual(["deploy"]);
    expect([message?.grid.col, message?.caret]).toEqual([COL - 1 - 3, 3]);
    expect(await accept()).toBe(line("A", 3, "deploy "));
  }, 20000);

  test("an emoji before a space: the popup lists what comes next", async () => {
    const message = await show(type("echo 🎉 && make "));
    expect(message?.items.map((item: any) => item.label)).toEqual(["build", "deploy", "dev"]);
    expect(await accept()).toBe(line("A", 0, "build "));
  }, 20000);

  test("an emoji before a finished word: the popup closes, and Tab changes nothing", async () => {
    expect((await show(type("echo 🎉 && make dep")))?.items[0]?.label).toBe("deploy");
    const from = edit("echo 🎉 && make dep ");
    expect(await until(() => shown.slice(from).find((message) => message.cmd === "hide"))).toBeDefined();
    expect(await accept()).toBe(line("A", -1, ""));
  }, 20000);

  for (const [name, word, folder, chars, cells] of [
    ["a CJK letter", "日", "日本/", 1, 2],
    ["an emoji", "🎉", "🎉x/", 1, 2],
    ["a family emoji", "👨‍👩‍👧", "👨‍👩‍👧x/", 5, 2],
    ["a flag", "🇪🇸", "🇪🇸x/", 2, 2],
    ["a combining accent", "e\u0301", "e\u0301t/", 2, 1],
  ] as const) {
    test(`a word with ${name}: Tab removes it in characters, and the popup starts its width left of the cursor`, async () => {
      const message = await show(type(`cd ${word}`));
      expect(message?.items[0]?.label).toBe(folder);
      expect([message?.grid.col, message?.caret]).toEqual([COL - 1 - cells, cells]);
      expect(await accept()).toBe(line("A", chars, folder));
    }, 20000);
  }

  test("after a command name, the popup starts one cell right of the cursor", async () => {
    const message = await show(type("make"));
    expect(message?.items[0]?.label).toBe("make");
    expect([message?.grid.col, message?.caret]).toEqual([COL, -1]);
  }, 20000);

  test("the shell's alias file completes an alias like its command", async () => {
    const file = join(work, "aliases", String(process.pid));
    writeFileSync(file, "m=make\nll=ls -l\n");
    chmodSync(file, 0o664);
    shell?.write("U\n");
    const message = await show(type("m "));
    expect(message?.items.map((item: any) => item.label)).toEqual(["build", "deploy", "dev"]);
    expect(await accept()).toBe(line("A", 0, "build "));
  }, 20000);

  test("removes the alias file of a shell that has exited, and keeps the others", async () => {
    const exited = Bun.spawn(["true"]);
    await exited.exited;
    const gone = join(work, "aliases", String(exited.pid));
    writeFileSync(gone, "x=y\n");
    const other = await Bun.connect({ unix: join(work, "e.sock"), socket: { data() {} } });
    other.end();
    expect(await until(() => (existsSync(gone) ? undefined : true))).toBe(true);
    expect(existsSync(join(work, "aliases", String(process.pid)))).toBe(true);
  }, 20000);

  test("the popup stays open while the next list of folders loads", async () => {
    expect((await show(type("z al")))?.items.map((item: any) => item.label)).toEqual(["/tmp/alpha", "/tmp/alps"]);
    const from = edit("z alp");
    const next = await until(() => shown.slice(from).find((message) => message.cmd === "show" || message.cmd === "hide"));
    expect(next?.cmd).toBe("show");
  }, 20000);

  test("arrows and Tab do nothing while the next list of folders loads", async () => {
    await show(type("z be"));
    edit("z bet");
    shell?.write(line("K", "down") + "\n");
    expect(await accept()).toBe(line("A", -1, ""));
  }, 20000);

  async function slow(name: string, peer = shell, prefix = "") {
    expect((await show(type("make dep", undefined, peer)))?.items[0]?.label).toBe("deploy");
    const from = edit(`slow-tool ${name} ${prefix}`, undefined, peer);
    const release = await until(() => pending.get(name));
    expect(release).toBeDefined();
    return {
      from,
      async finish(values = ["slow-value"]) {
        release!(values);
        expect(await until(() => settled.has(name) || undefined)).toBe(true);
      },
    };
  }

  test("a slow result replaces the old popup without another edit", async () => {
    const { from, finish } = await slow("wait");
    // The daemon is a separate process; cross its former 300 ms display deadline.
    await Bun.sleep(410);
    expect(await accept()).toBe(line("A", -1, ""));
    await finish();
    expect((await show(from))?.items.map((item: { label: string }) => item.label)).toEqual(["slow-value"]);
    expect(shown.slice(from).some((m) => m.cmd === "hide")).toBe(false);
  });

  test("an empty result closes the old popup", async () => {
    const { from, finish } = await slow("empty");
    await finish([]);
    expect(await until(() => shown.slice(from).find((m) => m.cmd === "hide"))).toBeDefined();
    expect(await accept()).toBe(line("A", -1, ""));
  });

  test("a generated exact match closes the provisional popup when no longer match remains", async () => {
    const { from, finish } = await slow("exact", shell, "backup");
    expect((await show(from))?.items.map((item: { label: string }) => item.label)).toEqual(["db-backup"]);
    await finish(["backup"]);
    expect(await until(() => shown.slice(from).find((m) => m.cmd === "hide"))).toBeDefined();
    expect(await accept()).toBe(line("A", -1, ""));
  });

  for (const [name, message] of [["esc", line("K", "esc")], ["dismiss", "N"], ["execute", "X"], ["hidden", ""]] as const) {
    test(`a slow result stays dismissed after ${name}`, async () => {
      const { from, finish } = await slow(name);
      const at = replies.length;
      if (message) shell!.write(message + "\n");
      else helperPeer!.write('{"event":"hidden"}\n');
      expect(await until(() => replies.slice(at).find((r) => r === line("S", 0)))).toBeDefined();
      await finish();
      expect(await accept()).toBe(line("A", -1, ""));
      expect(shown.slice(from).some((m) => m.cmd === "show")).toBe(false);
    });
  }

  for (const name of ["replace", "switch"]) {
    test(`a slow result cannot overwrite a newer edit: ${name}`, async () => {
      const { finish } = await slow(name);
      const peer = name === "switch" ? await connectShell() : shell;
      try {
        const from = edit("make bu", undefined, peer);
        expect((await show(from))?.items[0]?.label).toBe("build");
        await finish();
        expect(await accept(peer)).toBe(line("A", 2, "build "));
        expect(shown.slice(from).some((m) => m.items?.some((i: { label: string }) => i.label === "slow-value"))).toBe(false);
      } finally {
        if (peer !== shell) peer?.end();
      }
    });
  }

  test("a disconnected shell's slow result cannot reopen the popup", async () => {
    const peer = await connectShell();
    const { from, finish } = await slow("disconnect", peer);
    peer.end();
    expect(await until(() => shown.slice(from).find((m) => m.cmd === "hide"))).toBeDefined();
    await finish();
    expect(await accept()).toBe(line("A", -1, ""));
    expect(shown.slice(from).some((m) => m.cmd === "show")).toBe(false);
  });

  test("a cursor past the end of the line is read as the end", async () => {
    const message = await show(type("cd 🎉", 99));
    expect(message?.items[0]?.label).toBe("🎉x/");
    expect(await accept()).toBe(line("A", 1, "🎉x/"));
  }, 20000);
});
