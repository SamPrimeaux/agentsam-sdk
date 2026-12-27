import fs from 'node:fs';
import path from 'node:path';
import { ignoreGeneratedState } from '../../packages/agentsam-repository/src/generated-state.js';

/**
 * Machine writes receipts and cache under <target>/.agentsam/machine (beside a
 * file target). Published engines do not ignore that folder themselves.
 */
export function ignoreMachineState(target) {
  const directory = fs.statSync(target).isDirectory() ? target : path.dirname(target);
  const state = path.join(directory, '.agentsam/machine');
  if (fs.existsSync(state)) ignoreGeneratedState(state);
}
