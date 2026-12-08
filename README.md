<img src="assets/icon.png" width="96" alt="Figxit app icon">

# Figxit

IDE autocomplete for your terminal on macOS. As you type in zsh, bash, or fish, Figxit lists subcommands, options, files, Makefile targets, and `package.json` scripts, ranked by what you use in the current project.

Free and open source. No account, no AI chat, no telemetry.

<img src="assets/hero.png" width="880" alt="A terminal window on a Mac desktop with make typed, and the list of Makefile targets with their help text and red icons on the production ones">

## Features

- **Commands you run, with their icons**: type `p` for `python3`, `pnpm`, `psql`
- **Subcommands and options** for 700+ tools, with [carapace](#carapace-completions) for newer flags
- **Live values**: git branches, SSH hosts, files and folders
- **Makefile targets and `package.json` scripts**, with their help text
- **Ranked by your history** in the current folder, with [Atuin](https://atuin.sh)
- **Red icons for production** targets, scripts, and hosts
- **Shell aliases**: with `alias k=kubectl`, the first row shows `k` and `alias → kubectl`
- **zoxide**: `z rack` lists the folders `z` would jump to
- **[tldr examples](#tldr-examples)** when no completions match
- **zsh, bash, and fish**, in Ghostty, iTerm2, Terminal, Tern, tmux, and the terminals of VS Code, Cursor, Zed (experimental), and Herdr.app (experimental)

## Why it exists

Fig put autocomplete in the terminal: type `git ` and see every subcommand with a short description. Fig joined AWS in 2023 and shut down in September 2024. Its autocomplete moved to Amazon Q Developer CLI, then to Kiro CLI, and [Kiro CLI 3.0](https://kiro.dev/changelog/cli/3-0/) removed it in November 2026 with no replacement.

Figxit is a direct replacement for that autocomplete on macOS: a native app, open source, and maintained.

The open alternatives each miss a part:

- Shell completion opens only when you press Tab, and does not know what you use most.
- Tools that draw the list inside the terminal have to wrap your shell.
- History search finds past commands, but does not show what a command can do.

Figxit does all three: the list opens as you type, it knows 700+ tools, and your history sets the order.

## What it does

### Subcommands and options

Figxit uses the open source Fig specs for 700+ tools. Type a command and a space for its subcommands, or a dash for its options.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/git-dark.png">
  <img src="assets/git.png" width="640" alt="Terminal window with git ch typed and the list of matching git subcommands">
</picture>

Specs also fill in live values: git branches after `git checkout `, hosts after `ssh `, files and folders where a command takes a path. Your git and gh aliases work too: `git co ` completes like `git checkout `. So do your shell aliases and fish abbreviations: with `alias k=kubectl`, `k get ` completes like `kubectl get `. For a shell function or anything else your shell doesn't list as an alias, add a line like `k=kubectl` to `~/.config/figxit/aliases`. The file takes the lines `alias` prints, its lines win over your shell's aliases, and edits apply right away.

Explicit paths like `shfmt ./` complete even without a spec. File arguments can reuse paths from earlier on the same line. In `mv ./*`, Tab can insert an extension pattern such as `./*.jpg`.

### Your own specs

Save a [Fig spec](https://github.com/withfig/autocomplete-tools/blob/main/types/index.d.ts) in `~/.config/figxit/specs/<command>.js`. For example, `prlctl.js` can list VM names after `prlctl start `:

```js
const vms = {
  script: ["prlctl", "list", "--all", "--output", "name", "--no-header"],
  splitOn: "\n",
};
export default {
  name: "prlctl",
  subcommands: [{ name: "start", args: { name: "vm", generators: vms } }],
};
```

Your spec overrides carapace and Fig on the next keystroke. Keep the file and its directories owned by you or root and protected from other users' writes.

### Makefile targets and scripts

`make ` lists the targets in the current folder, with their help text. `npm run `, `pnpm `, `yarn `, and `bun run ` list the scripts in `package.json`, with the command each one runs. See [Conventions](#conventions) for the help text and the icons.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/scripts-dark.png">
  <img src="assets/scripts.png" width="640" alt="Terminal window with npm run typed and the list of package.json scripts with the command each one runs">
</picture>

### Ranking from your history

With a readable [Atuin](https://atuin.sh) history database, Figxit ranks commands by where and how recently you used them. Setup shows **Connected** when the engine can read that database. If it shows **No database**, check Atuin's `db_path`; completions still work without history.

### zoxide

`z rack` lists the folders zoxide matches, in the order `z` would jump.

## Conventions

Figxit follows conventions many projects already use. All of them are optional.

### Makefile help text

```make
##@ Development
dev: ## Start the stack with hot reload
test: ## Run the unit tests

##@ Release
release: ## [prod] Publish the app
```

| You write | Figxit shows |
|---|---|
| `##@ Development` | A section name in front of the targets below it |
| `dev: ## Start the stack` | "Start the stack" as the description of `dev` |
| `release: ## [prod] Publish the app` | A red icon on `release`. The tag itself is hidden |

The tags are `[prod]`, `[production]`, `[danger]`, and `[caution]`, at the start of the help text.

### Red icon for production

A row gets a red icon when:

| Rule | Examples |
|---|---|
| The name is in capitals | SSH host `PROD`, target `DEPLOY` |
| The name has the word `prod` or `production` | `deploy:prod`, `api-prod`, `prod-db-1` |
| A Makefile target has a tag in its help text | `release: ## [prod] Publish the app` |

It applies to Makefile targets, `package.json` scripts, and live values like SSH hosts and Docker contexts. It does not apply to files, subcommands, options, or your history. The red icon is a visual warning; it does not change how the keys work.

### Icons from the name

A verb in a target or script name picks the icon: `dev`, `start`, and `serve` get play, `test` a check, `build` a hammer, `lint` a wand, `db:migrate` a database, and `dev-down` a stop. The list is in `engine/src/verbs.ts`.

## Install

1. Download [Figxit.dmg](https://figxit.com/download/Figxit.dmg), open it, and move Figxit to Applications. Or install it with Homebrew:

   ```bash
   brew install --cask en3sis/tap/figxit
   ```

2. Open Figxit. The setup window shows one line for your shell. Click **Add**, or add it yourself:

   ```bash
   # zsh, in ~/.zshrc
   eval "$('/Applications/Figxit.app/Contents/MacOS/figxit-engine' init zsh)"

   # bash, in ~/.bashrc
   eval "$('/Applications/Figxit.app/Contents/MacOS/figxit-engine' init bash)"

   # fish, in ~/.config/fish/conf.d/figxit.fish
   status is-interactive; and '/Applications/Figxit.app/Contents/MacOS/figxit-engine' init fish | source
   ```

3. Open a new terminal and type a command.

You need an Apple Silicon Mac with macOS 13 or later, and zsh, bash 5, or fish 4. The bash that comes with macOS is 3.2 and too old.

New versions install from the menu bar icon. If something looks off, run `figxit doctor`.

To hide the menu bar icon, turn off **Show in menu bar** in Settings. Run `figxit open` to show it again and open Settings.
**⌘W** closes Settings and leaves Figxit running.

## Keys

| Key | What it does |
|---|---|
| Up, Down | Move through the list |
| Tab | Insert the highlighted row |
| Enter | Use your shell's usual Enter binding on the line as typed |
| Esc | Close the list |

Leave a clipped row highlighted for 0.4 seconds to see its full text. Moving to another row folds it back.

When the list is closed, your keys work as before.

For a typo like `git stauts`, Tab accepts the suggested `status`; Enter submits `git stauts`.

After Esc, the shell waits to tell it apart from arrow keys: 400 ms in zsh, 500 ms in bash. Figxit sets this wait to 50 ms, unless you set your own `KEYTIMEOUT` (zsh) or `keyseq-timeout` (bash), or you have a key binding of two or more keys that starts with a letter, like `jk`.

## Works with

| | Supported |
|---|---|
| Shells | zsh, bash 5 or later, fish 4 or later |
| Terminals | Ghostty, iTerm2, Terminal, Tern (with Accessibility). Herdr.app, experimental, with the same setting as Zed |
| Editors | VS Code and Cursor, with Accessibility. Zed, experimental, with a setting |
| Multiplexers | tmux and herdr, in any terminal app |
| Not tested yet | WezTerm, Alacritty, and kitty without tmux, other editors built on VS Code, JetBrains IDEs |

Split panes and the terminal in VS Code or Cursor need Accessibility. Zed and Herdr.app need a setting. See below.

## Extra completions

The completions for the AWS CLI (37 MB), the Azure CLI (13 MB), and the Google Cloud CLI (14 MB) are not in the app, to keep it small. Download them in Settings > Extra completions, or in the terminal:

```bash
figxit extras             # list them
figxit extras add aws     # download one
figxit extras remove aws  # remove it
```

Typing `aws `, `az `, or `gcloud ` offers the missing download. Press Tab to install it. The prompt stops after five offers.

### carapace completions

The bundled Fig specs date to May 2025. [carapace](https://carapace.sh) adds newer flags and subcommands and fills gaps in argument completion. `figxit doctor` reports how many commands it covers.

Once carapace is installed, **Check for Updates** checks its release without downloading anything. If it’s up to date, the row shows the installed version and disk usage again after three seconds. If a newer version is available, click **Update** to install it.

```bash
figxit extras add carapace     # install (20 MB)
figxit carapace check          # check only
figxit carapace update         # install available updates
figxit extras remove carapace
```

Figxit keeps its own carapace in `~/.local/state/figxit/carapace` and its generated specs in `~/.config/figxit/carapace-specs`. Your Homebrew installation, config and cache stay separate.

### tldr examples

If no completions match, Figxit shows [tldr examples](https://tldr.sh) for the resolved command. For `xip`, Tab on `--expand path/to/file.xip` inserts `--expand ` and leaves the dimmed filename for you to fill in.

```bash
figxit extras add tldr      # install English pages (3.4 MB)
figxit tldr check           # check only
figxit extras remove tldr
```

Pages live in `~/.local/state/figxit/tldr`, separate from your tldr client. In **Settings > Extra completions**, **Check for Updates** checks the upstream checksum; **Update** downloads changed pages.

## Panes, editors, and Accessibility

To place the list, Figxit needs to know where the text area of your terminal is on screen. Without Accessibility, macOS only tells it where the window is. That is enough when one shell fills the window, but not when the window has more than one text area.

These work without Accessibility:

- one shell in each window or tab
- tmux panes, because tmux reports where the pane is
- herdr panes, because herdr reports where the pane is

These need Accessibility, and the list stays hidden without it:

- a split of the terminal app, like Cmd+D in iTerm2 or Ghostty, with or without tmux
- one tmux session attached in two splits (the list shows in the focused one)
- the terminal in VS Code or Cursor, with or without tmux
- Tern, including blocks with Lenses

To allow it, click **Allow…** in Figxit Setup or in Settings, then turn on Figxit in System Settings > Privacy & Security > Accessibility (called Device Control and Data Access in macOS 27). Figxit opens Setup the first time it finds one of these terminals without the permission, and `figxit doctor` shows the state.

Figxit uses Accessibility to read the position and size of the focused text area, nothing else. It does not read the text, and it does not click or type. In editors built on Electron, like VS Code, it also turns on the accessibility tree the first time you type in the terminal, so the first list after the editor starts can be missing.

Splits are tested in iTerm2 and Ghostty, and editor terminals in VS Code and Cursor. Other editors built on VS Code use the same terminal but are not tested yet.

### Zed and Herdr.app (experimental)

Zed and Herdr.app report only their window to Accessibility, not their terminal panes. To place the list in their terminals, turn on **Settings > Experimental > Zed and Herdr terminals**, then quit and reopen the app. If macOS asks whether to allow Figxit Input, click Allow.

The setting adds a hidden input method, the macOS component that also places the window of Chinese and Japanese input next to the text cursor. Figxit uses it only to ask the app where its text cursor is. It does not read or change what you type, and your keyboard layout stays as it is. Fig and Amazon Q used the same method.

Turning the setting off removes the input method. Accessibility is not needed for these apps. Tested in Zed 1.27 on macOS 27. Herdr.app is not tested yet.

## How it works

Figxit has three parts that talk over local sockets:

```mermaid
flowchart LR
    shell["Shell script<br>zsh, bash, fish"] -- "line and cursor" --> engine["Engine<br>Bun"]
    engine -- "rows" --> app["App<br>Swift"]
    engine -- "text to insert" --> shell
```

- **Shell script** (`shell/`): sends the line to the engine after each key, without waiting. It waits for the selected row only when you press Tab with the list open.
- **Engine** (`engine/`): keeps the specs and your history in memory, builds the list, and ranks it. Values that need a command, like git branches, arrive a moment later, so the first rows are never slow.
- **App** (`helper/`): a menu bar app that draws the list under the cursor without taking focus, and restarts the engine if it stops.

Specs maintained by Figxit, for tools Fig does not cover well, live in `engine/src/figxit/`.

## Limits

- macOS only.
- Without Accessibility, the list stays hidden in split panes of the terminal app and in editor terminals.
- The terminals in Zed and Herdr.app need the experimental Zed and Herdr terminals setting.
- fish: the list is off in vi mode.
- Outside tmux, the terminal must report its cursor position.
- Values that need a live service, like `kubectl get`, show nothing if the service does not answer in 1.5 seconds.

## Privacy

Figxit runs on your Mac. It reads your shell history and the files in the current folder, and sends neither anywhere.

Figxit makes these network requests, to figxit.com unless noted:

- The daily update check, which reads one file. I count those checks and the app downloads by version and date, with no IP address and no identifier. You can turn the check off in Settings.
- Extra completions, only the ones you download. When an app update changes one you have, the engine downloads the new version.
- After you install carapace or tldr, Figxit checks GitHub daily and downloads updates.

Words from your history that look like secrets, such as a `--token` value or `API_KEY=...`, are not shown.

## Development

```bash
cd engine && bun install   # once
make dev                   # run the app from source, with reload
make test                  # unit tests
make build                 # build dist/Figxit.app
```

Builds need [Bun](https://bun.sh) and the Xcode command line tools. The Swift tests also need full Xcode.

## Credits

Completion specs: [withfig/autocomplete](https://github.com/withfig/autocomplete) (MIT) and [carapace-bin](https://github.com/carapace-sh/carapace-bin) (MIT). Examples: [tldr-pages](https://github.com/tldr-pages/tldr) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). Tool icons from [Simple Icons](https://simpleicons.org) (CC0), and the logos belong to their owners. Updates by [Sparkle](https://sparkle-project.org) (MIT).

Figxit is not affiliated with Fig, Amazon, or Kiro.

## Licence

MIT. See [LICENSE](LICENSE).
