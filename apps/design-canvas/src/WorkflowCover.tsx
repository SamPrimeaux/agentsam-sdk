import { Bot, CircleDot, GitBranch, GitMerge, ListFilter, ShieldCheck, Workflow, Zap } from 'lucide-react';
import { workflowCoverLayout, type WorkflowCoverGraph } from './workflow-cover-layout';

const stepIcons = { action: Zap, agent: Bot, branch: GitBranch, approval: ShieldCheck, parallel: ListFilter, join: GitMerge, output: CircleDot };

export function WorkflowCover({ graph }: { graph: WorkflowCoverGraph }) {
  const { positioned, lines, hidden, width, height, stepW } = workflowCoverLayout(graph);
  return <span className="pt-wf-cover" aria-hidden="true">
    {positioned.length ? <svg viewBox={`0 0 ${width} ${height}`} focusable="false">
      <g className="pt-wf-cover-wires">
        {lines.map(({ key, from, to }) => {
          const bend = (from.x + to.x) / 2;
          const lift = from.y <= 36 ? 12 : from.y - 23;
          return <path key={key} d={from === to
            ? `M${from.x} ${from.y - 9} C${from.x - 26} ${lift} ${from.x + 26} ${lift} ${from.x} ${from.y - 9}`
            : from.x === to.x
              ? `M${from.x} ${from.y} Q${from.x + 47} ${(from.y + to.y) / 2} ${to.x} ${to.y}`
              : `M${from.x} ${from.y} C${bend} ${from.y} ${bend} ${to.y} ${to.x} ${to.y}`}/>;
        })}
      </g>
      {positioned.map(({ node, x, y }) => {
        const Icon = stepIcons[node.kind] ?? Workflow;
        return <g key={node.nodeKey} className="pt-wf-cover-step" data-accent={node.nodeKey === graph.entryNodeKey || node.kind === 'output'} transform={`translate(${x} ${y})`}>
          <rect x={-stepW / 2} y={-11} width={stepW} height={22} rx={6}/>
          <Icon size={13} x={-6.5} y={-6.5} strokeWidth={1.65}/>
        </g>;
      })}
    </svg> : <span className="pt-wf-cover-empty"><Workflow size={23}/>No steps yet</span>}
    {hidden > 0 && <span className="pt-wf-cover-count">+{hidden}</span>}
  </span>;
}
