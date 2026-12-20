// Boot lockup delegates to the shared Remote Control presentation module.
import { renderRemoteWordmark, remoteColorEnabled } from './presentation.js';

export function renderRemoteBoot({ columns = 80, color = true, version = '', companionEmoji = '' } = {}) {
  return renderRemoteWordmark({ columns, color, version, companionEmoji });
}
export function remoteBootColor(env = process.env) {
  return remoteColorEnabled(env);
}
