import { useEffect, useState } from "react";
import { Check, Github, Plus } from "lucide-react";
import { discoverIDESources, listIDEGithubRepos } from "@/lib/work/remote-ide-workspace";
import type { CloudRepo } from "@/lib/work/repo-tools";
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
        const sources = await discoverIDESources();
        const accounts = sources.github.map(source => source.account);
        const found: CloudRepo[] = [];
        for (const account of accounts) {
          let page: number | null = 1;
          while (page && page <= 10) {
            const listed: Awaited<ReturnType<typeof listIDEGithubRepos>> = await listIDEGithubRepos(account, page);
            found.push(...listed.repositories.filter(r => r.canPush).map(r => ({ account, fullName: r.fullName, defaultBranch: r.defaultBranch })));
            page = listed.nextPage ?? null;
          }
        }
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
