import { WorkflowEntrypoint } from 'cloudflare:workers';
import { executeCanvasWorkflow } from './work-workflow-runtime.js';
import { loadAccountWorkflow } from './work-workflows.js';

export class CanvasWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    return executeCanvasWorkflow(this.env, event.payload, step, loadAccountWorkflow);
  }
}
