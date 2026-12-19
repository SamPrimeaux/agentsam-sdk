# Geaux

Your senior engineering partner. Give Geaux an outcome and it works out what is actually wrong or needed, designs the change and checks it before calling it done. It carries sixteen engineering specialties and thirty-six business procedures, and it comes with its own companion artwork (the dark-blue gorilla at the laptop, twelve animated states).

One package, three ways to use it:

| Where | How |
| --- | --- |
| Claude, Codex or AgentSam as a plugin | Point the host at the folder printed by `npx geaux plugin-path`. All three host manifests ship in the package. |
| Your terminal | `npx geaux --prompt "your task"` (needs the AgentSam SDK, below) |
| Your app | `geaux companion` prints the companion's identity, every animated state and the art file paths, so an app can show Geaux without any SDK. |

## Install

```sh
npm install @inneranimalmedia/geaux
```

That is all you need for the plugin, the skills and the companion. They are plain files and work anywhere, with no SDK, no credentials and no network.

To let Geaux run coding tasks from the command line, also install the AgentSam SDK. It is an optional peer dependency, so nothing forces it on a project that only wants the plugin or the mascot:

```sh
npm install @inneranimalmedia/agentsam-sdk
```

## Commands

```sh
geaux skills --list                  # every skill, metadata only
geaux skills engineering-delegation  # read one discipline
geaux skills --references            # the full library (large)
geaux companion                      # identity, states and art paths
geaux plugin-path                    # folder to hand to a plugin host
geaux doctor                         # what is installed and whether the SDK can run tasks
geaux --prompt "task"                # run a coding turn (needs the SDK)
geaux run tree <parent_run_id>       # SDK run commands (needs the SDK)
```

Without the SDK, `geaux --prompt` stops with the one-line install command instead of failing obscurely. With it, `doctor` reports the SDK version and whether its copy of the Geaux skill matches this package. A different revision is reported, not blocked, because the SDK and Geaux release independently. Doctor checks the install only; it does not test live sign-in or model calls.

## What the plugin does and doesn't do

The skills give a host Geaux's expertise. They grant no tools of their own. In ChatGPT and Codex, running code and using tools needs the host's own authorized AgentSam runtime connection, and npm cannot create that connection. For that reason the package advertises no MCP service.

## Build and release

The skill and the artwork each have one source in the repo: `skills/agentsam-geaux` and `assets/brand/inneranimal-companions/v1/geaux/workstation/v4`. Building projects them into the package, and `plugin.json` is the single source for the three host manifests.

```sh
npm --prefix packages/geaux test
npm pack ./packages/geaux --dry-run --json
```

Publishing is done by the owner with `npm publish`.
