process.env.FIGXIT_SPECS = "off";
process.env.FIGXIT_USER_SPECS = "/nonexistent/figxit-user-specs";
process.env.FIGXIT_CARAPACE_SPECS = "/nonexistent/figxit-carapace-specs";

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAliases } from "../src/aliases";
import { History } from "../src/history";
import { registerSpec } from "../src/specs";
import { suggest as suggestAsync } from "../src/suggest";
import { installTldr, parsePage, renderExample, tldrPage, tldrStatus, updateTldr } from "../src/tldr";

const root = mkdtempSync(join(tmpdir(), "figxit-tldr-"));
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function pages(name: string, entries: Record<string, [string, string][]>): string {
  const home = join(root, name);
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "pages.json"), JSON.stringify({ pages: entries }));
  process.env.FIGXIT_TLDR_HOME = home;
  return home;
}

async function list(buffer: string, aliases?: ReadonlyMap<string, string>) {
  const result = await suggestAsync(buffer, buffer.length, "/", new History("/nonexistent"), 0, aliases);
  return result.more ? await result.more : result.now;
}

describe("tldr pages", () => {
  test("a page keeps each example with its description, without the mnemonic brackets", () => {
    const page = "# tar\n\n> Archiving utility.\n> More information: <https://example.com>.\n\n- E[x]tract a (compressed) archive [f]ile:\n\n`tar xf {{path/to/source.tar}}`\n\n- List `tar` contents:\n\n`tar tf {{file}}`\n";
    expect(parsePage(page)).toEqual([
      ["Extract a (compressed) archive file", "tar xf {{path/to/source.tar}}"],
      ["List tar contents", "tar tf {{file}}"],
    ]);
  });

  test("a short-or-long choice becomes the long name, a placeholder is dimmed and ends what can be inserted", () => {
    const tar = renderExample("tar xf {{path/to/source.tar}} {{[-C|--directory]}} {{path/to/directory}}");
    expect(tar.text).toBe("tar xf path/to/source.tar --directory path/to/directory");
    expect(tar.dim).toEqual([[7, 18], [38, 17]]);
    expect(tar.text.slice(0, tar.fixed)).toBe("tar xf ");
    const commit = renderExample('git commit {{[-a|--all]}} {{[-m|--message]}} "{{message}}"');
    expect(commit.text.slice(0, commit.fixed)).toBe("git commit --all --message ");
    const pods = renderExample("kubectl {{[po|pods]}} {{--context|--namespace}} {{name}}");
    expect(pods.text).toBe("kubectl pods --context|--namespace name");
    expect(pods.text.slice(0, pods.fixed)).toBe("kubectl pods ");
  });
});

describe("examples when nothing is found", () => {
  registerSpec("ztool", { name: "ztool", options: [{ name: "--flag" }] });
  registerSpec("ytool", { name: "ytool", subcommands: [{ name: "start" }] });

  test("right after the command name: Run, then every example from the space on, none chosen", async () => {
    pages("lead", {
      xtool: [
        ["Expand the archive", "xtool --expand {{path/to/file.xip}}"],
        ["Show the version", "xtool --version"],
        ["Open a file", "xtool {{path/to/file}}"],
      ],
    });
    const found = (await list("xtool"))!;
    expect(found.items.map((item) => [item.label, item.insert])).toEqual([
      ["xtool", undefined],
      ["--expand path/to/file.xip", " --expand "],
      ["--version", " --version "],
      ["path/to/file", " "],
    ]);
    expect(found.items[0]!.run).toBe(true);
    expect(found.items[0]!.detail).toBe("command");
    expect(found.items.slice(1).some((item) => item.pick || item.likely)).toBe(false);
    expect(found.items[1]!.dim).toEqual([[9, 16]]);
    expect(found.items[1]!.detail).toBe("Expand the archive");
    expect(found).toMatchObject({ remove: 0, lead: 1 });
  });

  test("later words narrow the examples to the ones that go on from the line", async () => {
    pages("narrow", {
      xtool: [
        ["Create an archive", "xtool {{[-c|--create]}} {{[-f|--file]}} {{out.tar}} {{in}}"],
        ["Expand the archive", "xtool --expand {{path/to/file.xip}}"],
        ["Commit with a message", 'xtool --message "{{message}}"'],
      ],
    });
    expect((await list("xtool --e"))!.items.map((item) => [item.label, item.insert])).toEqual([["--expand path/to/file.xip", "--expand "]]);
    expect((await list("xtool --create "))!.items.map((item) => [item.label, item.insert])).toEqual([["--file out.tar in", "--file "]]);
    expect((await list("xtool --m"))!.items.map((item) => item.insert)).toEqual(["--message "]);
    // Nothing left to insert before the placeholder, and nothing else is found.
    expect(await list("xtool --expand ")).toBeNull();
    expect(await list("xtool --zzz")).toBeNull();
  });

  test("a spec that finds something wins; one that finds nothing gets the examples", async () => {
    pages("specs", {
      ytool: [["Stop it", "ytool stop"]],
      ztool: [["Run with a file", "ztool run {{file}}"]],
    });
    expect((await list("ytool "))!.items.map((item) => item.label)).toEqual(["start"]);
    expect((await list("ztool "))!.items.map((item) => item.label)).toEqual(["run file"]);
    expect((await list("ztool --f"))!.items.map((item) => item.label)).toEqual(["--flag"]);
  });

  test("ls aliased to eza uses eza examples and keeps the alias on the command line", async () => {
    pages("ls-alias", {
      ls: [["Only directories", "ls {{[-d|--directory]}} */"]],
      eza: [["One per line", "eza --oneline"], ["List all in long format", "eza {{[-al|--all --long]}}"]],
    });
    const aliases = parseAliases("ls=eza --group-directories-first\nl=ls");
    for (const name of ["ls", "l"]) {
      const found = (await list(name, aliases))!;
      expect(found.items.map((item) => [item.label, item.insert])).toEqual([
        [name, undefined], ["--oneline", " --oneline "], ["--all --long", " --all --long "],
      ]);
      expect(found.remove).toBe(0);
      expect(found.items[0]!.detail).toBe("alias → eza --group-directories-first");
    }
    expect((await list("ls --o", aliases))?.items.map((row) => row.insert)).toEqual(["--oneline "]);
    expect(await list("ls --dir", aliases)).toBeNull();
    aliases.set("ls", "no-page-tool");
    expect(await list("ls", aliases)).toBeNull();
    expect((await list("ls"))?.items.at(-1)?.insert).toBe(" --directory */ ");
  });

  test("alias subcommands constrain examples and take precedence when a real spec has candidates", async () => {
    pages("sub-alias", {
      xtool: [["List all", "xtool list --all"], ["Sorted list", "xtool list --sort --verbose"], ["Stop all", "xtool stop --all"]],
      ytool: [["Stop it", "ytool stop"]],
    });
    const aliases = parseAliases("xl=xtool --verbose list\ny=ytool");
    expect((await list("xl", aliases))?.items.map((row) => row.label)).toEqual(["xl", "--all"]);
    expect(await list("xl --unknown ", aliases)).toBeNull();
    const hinted = (await list("y", aliases))!.items;
    expect(hinted.map((row) => row.label)).toEqual(["y", "start"]);
    expect(hinted[0]).toMatchObject({ run: true, detail: "alias → ytool" });
  });

  test("no pages, no examples", async () => {
    process.env.FIGXIT_TLDR_HOME = join(root, "none");
    expect(await list("xtool")).toBeNull();
    expect(tldrStatus().installed).toBe(false);
  });
});

describe("tldr download", () => {
  const source = join(root, "source");
  for (const [path, body] of Object.entries({
    "osx/xtool.md": "# xtool\n\n- From osx:\n\n`xtool --mac`\n",
    "common/xtool.md": "# xtool\n\n- From common:\n\n`xtool --any`\n",
    "common/other.md": "# other\n\n- Other:\n\n`other {{x}}`\n",
    "linux/lonly.md": "# lonly\n\n- Linux only:\n\n`lonly`\n",
    "windows/win.md": "# win\n\n- Windows:\n\n`win`\n",
    "LICENSE.md": "CC BY 4.0\n",
  })) {
    mkdirSync(join(source, path, ".."), { recursive: true });
    writeFileSync(join(source, path), body);
  }
  const archive = join(root, "pages.zip");
  Bun.spawnSync(["/usr/bin/zip", "-qr", archive, "osx", "common", "linux", "windows", "LICENSE.md"], { cwd: source });
  const bytes = readFileSync(archive);
  const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

  function serve(sum: string, requests: string[]) {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      requests.push(url);
      if (url === "https://api.github.com/repos/tldr-pages/tldr/releases/latest") {
        return Response.json({
          assets: [
            { name: "tldr-pages.en.zip", size: bytes.length, updated_at: "2026-12-08T12:17:55Z", browser_download_url: "https://dl.invalid/en.zip" },
            { name: "tldr.sha256sums", size: 100, updated_at: "2026-12-08T12:17:55Z", browser_download_url: "https://dl.invalid/sums" },
          ],
        });
      }
      if (url === "https://dl.invalid/sums") return new Response(`${sum}  tldr-pages.zip\n${sum}  tldr-pages.en.zip\n`);
      if (url === "https://dl.invalid/en.zip") return new Response(bytes);
      return new Response(null, { status: 404 });
    }) as typeof fetch;
  }

  test("installs this system's page first, keeps the license, and records the pages", async () => {
    const home = join(root, "download");
    process.env.FIGXIT_TLDR_HOME = home;
    serve(sha, []);
    expect(await installTldr()).toBeNull();
    expect(tldrPage("xtool")).toEqual([["From osx", "xtool --mac"]]);
    expect(tldrPage("other")).toEqual([["Other", "other {{x}}"]]);
    expect(tldrPage("lonly")).toEqual([["Linux only", "lonly"]]);
    expect(tldrPage("win")).toBeNull();
    expect(tldrPage("constructor")).toBeNull();
    expect(readFileSync(join(home, "LICENSE.md"), "utf8")).toBe("CC BY 4.0\n");
    expect(tldrStatus()).toMatchObject({ installed: true, updated: "2026-12-08", outdated: false, pages: 3 });
  });

  test("a download with the wrong checksum is refused and keeps the pages it had", async () => {
    const home = join(root, "refused");
    process.env.FIGXIT_TLDR_HOME = home;
    serve("0".repeat(64), []);
    expect(await installTldr()).toContain("checksum");
    expect(existsSync(join(home, "pages.json"))).toBe(false);
  });

  test("the daily check downloads again only when the checksum changed", async () => {
    const home = join(root, "daily");
    process.env.FIGXIT_TLDR_HOME = home;
    serve(sha, []);
    expect(await installTldr()).toBeNull();
    const requests: string[] = [];
    serve(sha, requests);
    expect(await updateTldr(Date.now())).toBeNull();
    expect(requests).toEqual([]);
    expect(await updateTldr(Date.now() + 2 * 86_400_000)).toBeNull();
    expect(requests).not.toContain("https://dl.invalid/en.zip");
    writeFileSync(join(home, "state.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(home, "state.json"), "utf8")), sha256: "old", checkedAt: 0 }));
    expect(tldrStatus().outdated).toBe(true);
    expect(await updateTldr(Date.now())).toBeNull();
    expect(requests).toContain("https://dl.invalid/en.zip");
    expect(tldrStatus().outdated).toBe(false);
  });
});
