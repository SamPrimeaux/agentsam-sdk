import type { ReactNode } from "react";

export function AgentProfileHero({ portrait, name, subtitle, actions, children, className }: {
  portrait: ReactNode;
  name: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return <header className={["agent-identity-centered", className].filter(Boolean).join(" ")}>
    <div className="agent-identity-avatar">{portrait}{actions}</div>
    <h2>{name}</h2>
    {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
    {children}
  </header>;
}
