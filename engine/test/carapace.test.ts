process.env.FIGXIT_SPECS = "off";
process.env.FIGXIT_USER_SPECS = "/nonexistent/figxit-user-specs";
process.env.FIGXIT_TLDR_HOME = "/nonexistent/figxit-tldr";

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Spec } from "../src/specs";

const root = mkdtempSync(join(tmpdir(), "figxit-carapace-"));
const home = join(root, "home");
const realConfig = join(root, "real-config");
const realCache = join(root, "real-cache");
const specs = join(root, "specs");
process.env.FIGXIT_CARAPACE_HOME = home;
process.env.FIGXIT_CARAPACE_SPECS = specs;
process.env.XDG_CONFIG_HOME = realConfig;
process.env.XDG_CACHE_HOME = realCache;
afterAll(() => rmSync(root, { recursive: true, force: true }));

const { CARAPACE_GENERATOR, carapaceEnv, carapaceValues, convertCarapace, mergeCarapace } = await import("../src/carapace");
const { suggest } = await import("../src/suggest");
const { History } = await import("../src/history");
const { registerSpec } = await import("../src/specs");

beforeAll(() => {
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "carapace"), `#!/bin/sh
printf '%s\\0' "$@" >> '${root}/'"$1".argv
printf '%s\\n' "$XDG_CONFIG_HOME" "$CARAPACE_BRIDGES" > '${root}/'"$1".env
case "$1" in
  crate-tool) printf '%s' '{"values":[{"value":"syscall_wrapper","description":"member"}]}' ;;
  leaf-*) printf '%s' '{"values":[{"value":"dynamic-value"}]}' ;;
  attached-*)
    for word in "$@"; do last=$word; done
    case "$last" in
      --color=|-c=) printf '{"values":[{"value":"%sred"}]}' "$last" ;;
      --path=src/) printf '%s' '{"nospace":"/","values":[{"value":"--path=src/main.rs","tag":"files"},{"value":"--path=src/maps/","tag":"directories"}]}' ;;
      '') printf '%s' '{"values":[{"value":"red-spaced"}]}' ;;
      *) exit 1 ;;
    esac ;;
  bad-json) printf '%s' 'invalid JSON' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
});

function recordedArgs(command: string) {
  return readFileSync(join(root, `${command}.argv`), "utf8").split("\0").slice(0, -1);
}

const history = new History("/nonexistent");
async function complete(buffer: string, now = Date.now()) {
  const result = await suggest(buffer, buffer.length, root, history, now);
  return result.more ? await result.more : result.now;
}

describe("carapace spec to Fig spec", () => {
  const tree = convertCarapace({
    name: "tool",
    description: "A tool",
    persistentflags: { "-v, --verbose*": "More output" },
    commands: [
      {
        name: "build",
        aliases: ["b"],
        flags: {
          "-F, --features=*": "Features",
          "--color?": "When to color",
          "--internal&": "Hidden",
          "--format=": { description: "Format" },
        },
      },
      { name: "help", commands: [{ name: "build" }] },
      { name: "secret", hidden: true },
    ],
  });

  test("flags keep their names, value, repeat and persistence", () => {
    const build = tree.subcommands[0];
    expect(build.name).toEqual(["build", "b"]);
    expect(build.options.map((o: Spec) => o.name)).toEqual([["-F", "--features"], ["--color"], ["--format"]]);
    expect(build.options[0]).toMatchObject({ isRepeatable: true, args: { name: "value", generators: "carapace" } });
    expect(build.options[1]).toMatchObject({ requiresSeparator: true, args: { isOptional: true } });
    expect(build.options[2].description).toBe("Format");
    expect(tree.options[0]).toMatchObject({ name: ["-v", "--verbose"], isPersistent: true, isRepeatable: true });
  });

  test("hidden commands and the help topics are left out, and a leaf asks carapace for its arguments", () => {
    expect(tree.subcommands.map((s: Spec) => s.name[0])).toEqual(["build", "help"]);
    expect(tree.subcommands[1].subcommands).toBeUndefined();
    expect(tree.subcommands[0].args).toMatchObject({ isOptional: true, isVariadic: true, generators: "carapace" });
  });
});

describe("merging into the Fig spec", () => {
  const figGenerator = { script: ["cargo", "metadata"] };
  const fig = {
    name: "cargo",
    subcommands: [
      {
        name: ["test", "t"],
        description: "Old",
        options: [
          { name: ["-p", "--package"], args: { name: "package", generators: figGenerator } },
          { name: "--target", args: { name: "triple" } },
          { name: "--out-dir", args: { name: "dir" } },
        ],
      },
      { name: "legacy" },
    ],
  };
  const cara = {
    name: ["cargo"],
    subcommands: [
      {
        name: ["test", "t"],
        description: "New",
        options: [
          { name: ["-p", "--package"], args: { name: "value", generators: CARAPACE_GENERATOR } },
          { name: ["--target"], args: { name: "value", generators: CARAPACE_GENERATOR } },
          { name: ["-F", "--features"], description: "Features", args: { name: "value", generators: CARAPACE_GENERATOR } },
        ],
      },
      { name: ["clippy"], args: { name: "arg", generators: CARAPACE_GENERATOR } },
    ],
  };
  const merged = mergeCarapace(fig, cara);
  const test_ = merged.subcommands[0];

  test("Fig's own generator wins, an empty slot asks carapace", () => {
    expect(test_.options[0].args.generators).toBe(figGenerator);
    expect(test_.options[1].args.generators).toBe(CARAPACE_GENERATOR);
  });

  test("carapace adds what Fig lacks and nothing of Fig's is dropped", () => {
    expect(test_.options.map((o: Spec) => [].concat(o.name)[0])).toEqual(["-p", "--target", "--out-dir", "-F"]);
    expect(merged.subcommands.map((s: Spec) => [].concat(s.name)[0])).toEqual(["test", "legacy", "clippy"]);
    expect(test_.description).toBe("New");
    expect(merged.name).toBe("cargo");
    expect(fig.subcommands[0]!.description).toBe("Old");
  });

  test("a tree with no flags or commands leaves the Fig spec as it is", () => {
    expect(mergeCarapace(fig, { name: ["cargo"] })).toBe(fig);
  });

  for (const [kind, args] of [["missing", undefined], ["empty", []], ["null", null]] as const) {
    test(`a merged leaf's alias completes positional values with ${kind} Fig args`, async () => {
      const command = `leaf-${kind}`;
      const child = { name: "child", args };
      registerSpec(command, mergeCarapace(
        { name: command, subcommands: [child] },
        { name: command, subcommands: [{ name: ["child", "c"], args: { generators: CARAPACE_GENERATOR } }] },
      ));
      expect((await complete(`${command} c dy`))?.items.map((item) => item.label)).toEqual(["dynamic-value"]);
      expect(recordedArgs(command)).toEqual([command, "export", command, "c", ""]);
      expect(child).toEqual({ name: "child", args });
    });
  }

  test("an alias-only leaf keeps Fig's positional value sources in order", () => {
    const args = [{ suggestions: ["a"] }, { generators: figGenerator }, { template: "folders" }, { isCommand: true }, { loadSpec: "git" }];
    const fig = { name: "tool", subcommands: [{ name: "child", args }] };
    const cara = { name: "tool", subcommands: [{ name: ["child", "c"] }] };
    const child = mergeCarapace(fig, cara).subcommands[0];
    expect(child.name).toEqual(["child", "c"]);
    expect(child.args).toEqual(args);
    expect(fig.subcommands[0]!.name).toBe("child");
  });

  test("merged options inherit the separator unless Fig specifies one", async () => {
    const options = [{ name: "--inherit" }, { name: "--explicit", requiresSeparator: false }, { name: "--custom", requiresSeparator: ":" }];
    registerSpec("separator-tool", mergeCarapace(
      { name: "separator-tool", options },
      { name: "separator-tool", options: options.map(({ name }) => ({ name, requiresSeparator: true })) },
    ));
    const items = (await complete("separator-tool --"))?.items ?? [];
    expect(Object.fromEntries(items.map((item) => [item.label, item.insert]))).toEqual({
      "--inherit": "--inherit=", "--explicit": "--explicit ", "--custom": "--custom:",
    });
  });
});

describe("carapace export values", () => {
  test("paths become files and folders relative to the folder being typed", () => {
    const out = JSON.stringify({
      nospace: "/",
      values: [
        { value: "src/main.rs", tag: "files" },
        { value: "src/bin/", tag: "files" },
      ],
    });
    expect(carapaceValues(out, "src/")).toEqual([
      { name: "main.rs", type: "file" },
      { name: "bin/", type: "folder", insertValue: "bin/" },
    ]);
  });

  test("a value whose last character is in nospace is inserted without a space", () => {
    const out = JSON.stringify({ nospace: ",", values: [{ value: "name,", description: "column" }, { value: "uuid" }] });
    expect(carapaceValues(out, "")).toEqual([
      { name: "name,", description: "column", insertValue: "name," },
      { name: "uuid" },
    ]);
  });

  test("output that is not JSON gives no rows", () => {
    expect(carapaceValues("panic: oops", "")).toEqual([]);
  });
});

describe("carapace attached values", () => {
  function options(command: string) {
    registerSpec(command, { name: command, options: [
      { name: ["--color", "-c"], args: { generators: CARAPACE_GENERATOR } },
      { name: "--path", args: { generators: CARAPACE_GENERATOR } },
      { name: "--mode", args: { name: "mode" } },
    ] });
  }

  for (const [command, head] of [["attached-long", "--color="], ["attached-short", "-c="]] as const) {
    test(`${head} is one export argument and appears once on insertion`, async () => {
      options(command);
      const result = await complete(`${command} ${head}re`);
      expect(result?.items).toMatchObject([{ label: `${head}red`, insert: `${head}red ` }]);
      expect(result?.remove).toBe(`${head}re`.length);
      expect(recordedArgs(command)).toEqual([command, "export", command, head]);
    });
  }

  test("a completed option and a shell alias survive an attached-value query", async () => {
    const command = "attached-context";
    options(command);
    const line = "ac --mode=fast --color=re";
    const result = await suggest(line, line.length, root, history, Date.now(), new Map([["ac", command]]));
    expect((await result.more)?.items[0]?.insert).toBe("--color=red ");
    expect(recordedArgs(command)).toEqual([command, "export", command, "--mode=fast", "--color="]);
  });

  test("attached path values insert their directory once and leave folders open", async () => {
    const command = "attached-path";
    options(command);
    const result = await complete(`${command} --path=src/ma`);
    expect(result?.items.map((i) => [i.label, i.insert])).toEqual([
      ["--path=src/main.rs", "--path=src/main.rs "], ["--path=src/maps/", "--path=src/maps/"],
    ]);
    expect(result?.remove).toBe("--path=src/ma".length);
    expect(recordedArgs(command)).toEqual([command, "export", command, "--path=src/"]);
  });

  test("export caches attached and separate values independently across keystrokes", async () => {
    const command = "attached-cache";
    options(command);
    const now = Date.now();
    for (const value of ["r", "re"]) expect((await complete(`${command} --color=${value}`, now))?.items[0]?.label).toBe("--color=red");
    for (const value of ["r", "re"]) expect((await complete(`${command} --color ${value}`, now))?.items[0]?.label).toBe("red-spaced");
    expect(recordedArgs(command)).toEqual([command, "export", command, "--color=", command, "export", command, "--color", ""]);
  });

  test("ordinary Fig generators still receive separate tokens and reuse the same query", async () => {
    const calls: string[][] = [];
    const command = "fig-color";
    const generator = { custom(tokens: string[]) { calls.push(tokens); return ["red"]; } };
    registerSpec(command, { name: command, options: [{ name: "--color", args: { generators: generator } }] });
    const now = Date.now();
    expect((await complete(`${command} --color=re`, now))?.items[0]?.label).toBe("--color=red");
    expect((await complete(`${command} --color r`, now))?.items[0]?.label).toBe("red");
    expect(calls).toEqual([[command, "--color", "re"]]);
  });

  for (const command of ["bad-json", "bad-exit"]) {
    test(`${command} leaves static values available`, async () => {
      registerSpec(command, { name: command, options: [{ name: "--mode", args: { suggestions: ["safe"], generators: CARAPACE_GENERATOR } }] });
      expect((await complete(`${command} --mode=`))?.items.map((i) => i.label)).toEqual(["--mode=safe"]);
      expect(recordedArgs(command)).toEqual([command, "export", command, "--mode="]);
    });
  }
});

describe("isolation from the user's carapace", () => {
  test("Figxit's carapace gets its own config and cache, mirroring everything except carapace", () => {
    mkdirSync(join(realConfig, "gh"), { recursive: true });
    mkdirSync(join(realConfig, "carapace", "overlays"), { recursive: true });
    mkdirSync(join(realCache, "uv"), { recursive: true });
    process.env.CARAPACE_BRIDGES = "zsh,fish";
    const env = carapaceEnv(Date.now() + 120_000);
    delete process.env.CARAPACE_BRIDGES;
    expect(env.XDG_CONFIG_HOME).toBe(join(home, "config"));
    expect(env.XDG_CACHE_HOME).toBe(join(home, "cache"));
    expect(env.CARAPACE_BRIDGES).toBe("");
    expect(lstatSync(join(home, "config", "gh")).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(home, "cache", "uv")).isSymbolicLink()).toBe(true);
    const own = lstatSync(join(home, "config", "carapace"));
    expect(own.isSymbolicLink()).toBe(false);
    expect(own.isDirectory()).toBe(true);
  });

  test("completion runs Figxit's own binary by path with the isolated environment", async () => {
    registerSpec("crate-tool", {
      name: "crate-tool",
      subcommands: [{ name: "test", options: [{ name: "-p", args: { name: "package", generators: CARAPACE_GENERATOR } }] }],
    });
    process.env.CARAPACE_BRIDGES = "zsh";
    const buffer = "crate-tool test -p sys";
    const result = await suggest(buffer, buffer.length, root, new History("/nonexistent"), Date.now());
    delete process.env.CARAPACE_BRIDGES;
    const list = result.more ? await result.more : result.now;
    expect(list?.items.map((i) => i.label)).toEqual(["syscall_wrapper"]);
    const [config, bridges] = readFileSync(join(root, "crate-tool.env"), "utf8").split("\n");
    expect(recordedArgs("crate-tool")).toEqual(["crate-tool", "export", "crate-tool", "test", "-p", ""]);
    expect(config).toBe(join(home, "config"));
    expect(bridges).toBe("");
  });
});
