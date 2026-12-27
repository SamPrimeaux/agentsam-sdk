import {
  defineSettingsManifest,
  type SettingsUnitId,
} from "@inneranimalmedia/agentsam-settings/contracts";

export const localStudioSettingsManifest = defineSettingsManifest({
  productName: "AgentSam",
  units: [
    {
      id: "general",
      label: "General",
      group: "Account",
      description: "Your account and everyday preferences.",
      icon: "settings",
      views: [
        { id: "overview", label: "Overview" },
        { id: "account", label: "Account" },
        { id: "preferences", label: "Preferences" },
        { id: "security", label: "Security" },
      ],
    },
    {
      id: "notifications",
      label: "Notifications",
      group: "Account",
      description: "Choose which actionable product events should interrupt you.",
      icon: "bell",
    },
    {
      id: "usage",
      label: "Plan & Usage",
      group: "Account",
      description: "Model spend, tool activity, storage and runtime limits.",
      icon: "usage",
    },
    {
      id: "customize",
      label: "Customize",
      group: "AgentSam",
      description: "Apps, tools, connected plugins and advanced capabilities.",
      icon: "sliders",
      views: [
        { id: "plugins", label: "Plugins" },
        { id: "apps", label: "Apps" },
        { id: "widgets", label: "Widgets" },
        { id: "mcps", label: "MCPs" },
        { id: "skills", label: "Skills" },
        { id: "subagents", label: "Subagents" },
        { id: "rules", label: "Rules" },
        { id: "commands", label: "Commands" },
        { id: "hooks", label: "Hooks" },
      ],
    },
    {
      id: "agents",
      label: "Agents",
      group: "AgentSam",
      description: "Agents, cloud execution, model inventory and execution policy.",
      icon: "bot",
      views: [
        { id: "agents", label: "Agents" },
        { id: "cloud", label: "Cloud Agents" },
        { id: "models", label: "Models" },
        { id: "policy", label: "Policy" },
      ],
    },
    {
      id: "design",
      label: "Brand & Design",
      group: "Workspace",
      description: "Brand identity, visual tokens and design projections.",
      icon: "palette",
    },
    {
      id: "themes",
      label: "Themes",
      group: "Workspace",
      description: "Installed visual themes and navigation preferences.",
      icon: "theme",
      views: [
        { id: "themes", label: "Themes" },
        { id: "navigation", label: "Navigation" },
      ],
    },
    {
      id: "storage",
      label: "Storage",
      group: "Workspace",
      description: "Local and hosted storage targets used by AgentSam products.",
      icon: "storage",
    },
    {
      id: "network",
      label: "Browser & Network",
      group: "Connections",
      description: "Browser runtime, local device tunnel and provider connections.",
      icon: "network",
      views: [
        { id: "overview", label: "Overview" },
        { id: "browser", label: "Browser" },
      ],
    },
    {
      id: "keys",
      label: "Keys & Secrets",
      group: "Connections",
      description: "Account-scoped credentials and provider secrets.",
      icon: "key",
      views: [
        { id: "credentials", label: "AgentSam keys" },
        { id: "secrets", label: "Provider secrets" },
        { id: "services", label: "Service registry" },
      ],
    },
    {
      id: "git-prs",
      label: "Git & PRs",
      group: "Developer",
      description: "Repository connection, GitHub App installation and pull-request verification.",
      icon: "git",
      views: [
        { id: "github-app", label: "GitHub App" },
      ],
    },
    {
      id: "codebase",
      label: "Codebase",
      group: "Developer",
      description: "Repository intelligence, structural indexes and codebase policy.",
      icon: "code",
    },
    {
      id: "runtime",
      label: "Machines & Runtimes",
      group: "Developer",
      description: "Local, Docker, GCP and Cloudflare runtime configuration.",
      icon: "runtime",
    },
    {
      id: "operations",
      label: "Operations",
      group: "Developer",
      description: "Webhooks, email routing and delivery activity.",
      icon: "webhook",
    },
    {
      id: "docs",
      label: "Docs",
      group: "Developer",
      description: "Product contracts and documentation for AgentSam capabilities.",
      icon: "docs",
    },
  ],
});

const settingsUnitIds = new Set(
  localStudioSettingsManifest.units.map((unit) => unit.id),
);

export function normalizeSettingsUnit(value: string | undefined): SettingsUnitId {
  return settingsUnitIds.has(value as SettingsUnitId)
    ? (value as SettingsUnitId)
    : "general";
}
