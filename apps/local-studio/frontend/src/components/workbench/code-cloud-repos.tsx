import { useEffect, useState } from "react";
import { Check, Github, Plus } from "lucide-react";
import { listWritableRepos, type CloudRepo } from "@/lib/work/repo-tools";
import { useWorkStore } from "@/lib/work/store";

/** The signed-in account's GitHub repositories, as Code workspaces. */
export function CodeCloudRepos({ search, onPicked }: { search: string; onPicked: () => void }) {
  const selected = useWorkStore(state => state.codeCloudRepo);
  const select = useWorkStore(state => state.setCodeCloudRepo);
  const [repos, setRepos] = useState<CloudRepo[] | null>(null);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const found = await listWritableRepos();
        if (live) setRepos(found);
      } catch (error) {
        if (live) { setRepos([]); setProblem(error instanceof Error ? error.message : "GitHub is unavailable."); }
      }
    })();
    return () => { live = false; };
  }, []);

  const visible = (repos ?? []).filter(r => !search || r.fullName.toLowerCase().includes(search)).slice(0, 50);
  return (
    <>
      <div className="code-workspace__environment-section">GitHub repositories</div>
      {visible.map(repo => (
        <button type="button" key={repo.account + repo.fullName} className="code-workspace__environment-row"
          aria-pressed={selected?.fullName === repo.fullName} onClick={() => { select(repo); onPicked(); }}>
          <Github aria-hidden="true" />
          <span className="code-workspace__environment-copy"><span>{repo.fullName}</span><small>Cloud · {repo.defaultBranch}</small></span>
          {selected?.fullName === repo.fullName ? <Check className="code-workspace__selected-mark" aria-hidden="true" /> : null}
        </button>
      ))}
      {!visible.length ? <p className="code-workspace__environment-empty">{repos === null ? "Loading repositories…" : problem || "No repositories found."}</p> : null}
      {repos !== null && !repos.length ? (
        <a className="code-workspace__connect-workspace" href="/admin/settings"><Plus size={15} aria-hidden="true" />Connect GitHub in Settings</a>
      ) : null}
    </>
  );
}
