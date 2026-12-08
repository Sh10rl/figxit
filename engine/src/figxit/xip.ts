import type { Spec } from "../specs";

// xip prints its usage for an unknown option (xip -h). Its getopt also takes -x for --expand, which
// neither that usage nor carapace's xip spec lists.
const archive: Spec = {
  name: "archive",
  generators: {
    template: "filepaths",
    // 76 puts the archives above the folders, the way Fig's own specs rank the files they want.
    filterTemplateSuggestions: (paths: { name: string }[]) =>
      paths.flatMap((path) => (path.name.endsWith("/") ? [path] : /\.xip$/i.test(path.name) ? [{ ...path, priority: 76 }] : [])),
  },
};

const identity: Spec = {
  name: "identity",
  generators: {
    script: ["security", "find-identity", "-v"],
    postProcess: (out: string) =>
      out.split("\n").flatMap((line) => {
        const name = /^\s*\d+\)\s+\S+\s+"(.+)"$/.exec(line)?.[1];
        return name ? [{ name, description: "Signing identity" }] : [];
      }),
  },
};

export const xip: Spec = {
  name: "xip",
  description: "Create or expand a secure archive",
  options: [
    { name: ["-x", "--expand"], description: "Expand the archive into the current working directory", args: archive },
    { name: "--sign", description: "The name of the identity to use for signing", args: identity },
    { name: "--keychain", description: "The keychain to search for the signing identity", args: { name: "keychain", template: "filepaths" } },
    { name: "--timestamp", description: "Include a trusted timestamp with the signature" },
  ],
  args: { name: "input-file", template: "filepaths", isVariadic: true },
};
