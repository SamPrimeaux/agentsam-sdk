import { WorkflowEntrypoint } from 'cloudflare:workers';
import { runOnboarding, sendOnboardingCompleted } from './onboarding-workflow.js';

export class OnboardingWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    return runOnboarding(this.env, event.payload, step, sendOnboardingCompleted);
  }
}
