import { useEffect, useState } from "react";
import { Check, ChevronDown, Laptop, Plug, Server } from "lucide-react";
import {
  getAgentsamdToken,
  probeAgentsamd,
  requestAgentsamdPairing,
} from "@/lib/work/agentsamd-client";
import { listMachines, type Machine } from "@/lib/machines/client";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type LocalStatus = "checking" | "paired" | "unpaired" | "unreachable";

/**
 * Execution-target menu for Code. The three composer menus communicate:
 * workspace = which folder, machine = which computer runs it, branch = which
 * Git branch in that folder. A local workspace folder lives on this computer,
 * so "This computer" is the execution target; registered remote machines are
 * listed with their real status but cannot host this local folder — offering
 * a switch that silently kept executing locally would be a status lie.
 * Pairing is per-browser: selecting a saved workspace does not pair it.
 */
export function CodeMachinePicker({ onPaired }: { onPaired?: () => void }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<LocalStatus>("checking");
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState("");

  async function refresh() {
    setStatus("checking");
    const reachable = await probeAgentsamd();
    if (!reachable) {
      setStatus("unreachable");
    } else {
      setStatus(getAgentsamdToken() ? "paired" : "unpaired");
    }
    try {
      setMachines(await listMachines());
    } catch {
      setMachines([]);
    }
  }

  useEffect(() => {
    if (open) void refresh();
  }, [open]);

  async function pair() {
    if (pairing) return;
    setPairing(true);
    setError("");
    try {
      const result = await requestAgentsamdPairing();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      await refresh();
      onPaired?.();
    } finally {
      setPairing(false);
    }
  }

  const statusCopy: Record<LocalStatus, string> = {
    checking: "Checking connection…",
    paired: "Connected — this browser is paired with this computer",
    unpaired: "Not paired — this browser has not been approved on this computer yet",
    unreachable: "AgentSam host is not running or not reachable on this computer",
  };

  const remoteMachines = (machines ?? []).filter(
    (machine) => machine.executionLane === "remote" || machine.substrate !== "host",
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="code-workspace__context-chip code-workspace__machine"
          aria-label="Execution machine: This computer"
          title="Which computer runs Code in the selected workspace"
        >
          <Laptop aria-hidden="true" />
          <span>This computer</span>
          <ChevronDown aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="bottom" className="code-workspace__machine-menu">
        <div className="code-workspace__environment-section">Runs Code on</div>
        <div className="code-workspace__environment-row" aria-current="true">
          <Laptop aria-hidden="true" />
          <span className="code-workspace__environment-copy">
            <span>This computer</span>
            <small>{statusCopy[status]}</small>
          </span>
          <Check className="code-workspace__selected-mark" aria-hidden="true" />
        </div>
        {status === "unpaired" ? (
          <button
            type="button"
            className="code-workspace__connect-workspace"
            onClick={() => void pair()}
            disabled={pairing}
          >
            <Plug size={15} aria-hidden="true" />
            {pairing ? "Waiting for approval on this computer…" : "Pair this browser with this computer"}
          </button>
        ) : null}
        {error ? (
          <p role="alert" className="code-workspace__branch-empty text-destructive">{error}</p>
        ) : null}
        {remoteMachines.length ? (
          <>
            <div className="code-workspace__menu-separator" />
            <div className="code-workspace__environment-section">Registered machines</div>
            {remoteMachines.map((machine) => (
              <div
                key={machine.connectionId}
                className="code-workspace__environment-row code-workspace__machine-row--unavailable"
                title="A local workspace folder can only run on the computer it lives on. Connect a workspace on that machine to run Code there."
              >
                <Server aria-hidden="true" />
                <span className="code-workspace__environment-copy">
                  <span>{machine.name}</span>
                  <small>
                    {machine.status || machine.health || "registered"} · connect a workspace on
                    that machine to run Code there
                  </small>
                </span>
              </div>
            ))}
          </>
        ) : null}
        <p className="code-workspace__machine-note">
          Workspace picks the folder, this picks the computer that runs it, branch picks the Git
          branch inside that folder.
        </p>
      </PopoverContent>
    </Popover>
  );
}
