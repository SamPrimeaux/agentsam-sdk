import { repositoryInspect } from '../operations/repository-inspect.js';
import { brandScanOp } from '../operations/brand-scan.js';
import { securityScanOp } from '../operations/security-scan.js';
import { terminalExecOp } from '../operations/terminal-exec.js';
import { cadBlenderInspectOp } from '../operations/cad-blender-inspect.js';
import { cadBimIfcOps } from '../operations/cad-bim-ifc.js';
import { codebaseindexIngestOp } from '../operations/codebaseindex-ingest.js';
import { planningAstarOp } from '../operations/planning-astar.js';
import { planningGoapOp } from '../operations/planning-goap.js';
import { decisionEvaluateOp } from '../operations/decision-evaluate.js';
import { artifactRenderOp } from '../operations/artifact-render.js';
import { packageAuditOp } from '../operations/package-audit.js';
import { roboticsOps } from '../operations/robotics.js';
import { accountToolOps } from '../operations/account-tools.js';
import { architecturalKnowledgeOps } from '../operations/architectural-knowledge.js';

export const CORE_OPERATIONS = [
  repositoryInspect,
  brandScanOp,
  securityScanOp,
  terminalExecOp,
  cadBlenderInspectOp,
  ...cadBimIfcOps,
  codebaseindexIngestOp,
  planningAstarOp,
  planningGoapOp,
  decisionEvaluateOp,
  packageAuditOp,
  artifactRenderOp,
  ...roboticsOps,
  ...architecturalKnowledgeOps,
  ...accountToolOps,
];
