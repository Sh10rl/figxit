import type { Spec } from "../specs";

export const figxit: Spec = {
  name: "figxit",
  description: "Completion popup for the terminal",
  subcommands: [
    {
      name: "init",
      description: "Print the lines that load Figxit in a shell",
      args: { name: "shell", suggestions: ["zsh", "bash", "fish"] },
    },
    { name: "start", description: "Start the popup helper and the engine" },
    { name: "open", description: "Show the menu bar icon and open Settings" },
    { name: "stop", description: "Stop the popup helper and the engine" },
    {
      name: "doctor",
      description: "Check the installation",
      options: [{ name: "--json", description: "Print the result as JSON" }],
    },
    {
      name: "carapace",
      description: "Manage Figxit's copy of carapace",
      subcommands: [
        {
          name: "check",
          description: "Check for a new release without installing it",
          options: [{ name: "--json", description: "Print the result as JSON" }],
        },
        { name: "update", description: "Install the latest release and regenerate completions" },
      ],
    },
    {
      name: "tldr",
      description: "Manage Figxit's downloaded tldr pages",
      subcommands: [
        {
          name: "check",
          description: "Check for new pages without installing them",
          options: [{ name: "--json", description: "Print the result as JSON" }],
        },
      ],
    },
  ],
  options: [
    { name: ["--version", "-v"], description: "Print the version" },
    { name: "--help", description: "Print the commands" },
  ],
};
