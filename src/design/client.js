import { studioRequest } from '../remote-control/studio-client.js';

const CANVAS = '/api/work/canvases';
const SCENES = '/api/work/samsketch/scenes';
const ID = /^(canvas|sketch)_[a-z0-9-]{12,80}$/;
const HASH = /^[a-f0-9]{64}$/;

function designReference(id) {
  const match = typeof id === 'string' && ID.exec(id);
  if (!match) throw new Error('Use a saved canvas_… or sketch_… ID from agentsam design list. For local CAD use agentsam cad project get.');
  return match[1] === 'canvas'
    ? { source: 'canvas', path: CANVAS }
    : { source: 'scene', path: SCENES };
}

const listOf = (payload, key) => {
  if (payload?.ok !== true || !Array.isArray(payload[key])) throw new Error('Unexpected Local Studio design response.');
  return payload[key];
};

const kindOf = (source, summary, document) => source === 'canvas'
  ? (summary.creativeType || 'canvas')
  : (document?.format || summary.format || 'samsketch-scene');

/** Read the same saved documents as Local Studio. No local store, format conversion, or fallback. */
export function createDesignClient({ request = studioRequest } = {}) {
  return {
    async list({ source = 'all', kind } = {}) {
      if (!['all', 'canvas', 'scene'].includes(source)) throw new Error('Source must be all, canvas, or scene.');
      const [canvases, scenes] = await Promise.all([
        source === 'scene' ? [] : request(CANVAS).then(res => listOf(res, 'canvases')),
        source === 'canvas' ? [] : request(SCENES).then(res => listOf(res, 'scenes')),
      ]);
      const rows = [
        ...canvases.map(resource => ({ source: 'canvas', kind: kindOf('canvas', resource), resource })),
        ...scenes.map(resource => ({ source: 'scene', kind: kindOf('scene', resource), resource })),
      ];
      return rows.filter(row => !kind || row.kind === kind)
        .sort((a, b) => b.resource.updatedAt.localeCompare(a.resource.updatedAt) || a.resource.id.localeCompare(b.resource.id));
    },

    async get({ id, revision, expectedContentHash } = {}) {
      const { source, path } = designReference(id);
      if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) throw new Error('Revision must be a positive integer.');
      if (expectedContentHash !== undefined && (typeof expectedContentHash !== 'string' || !HASH.test(expectedContentHash))) {
        throw new Error('Expected content hash must be a lowercase SHA-256 digest.');
      }
      if (source === 'scene' && revision !== undefined) throw new Error('SamSketch only exposes the current saved scene.');
      const payload = await request(path + '/' + id + (revision === undefined ? '' : '?revision=' + revision));
      const resource = payload?.[source];
      const document = payload?.document;
      if (payload?.ok !== true || resource?.id !== id || !document || typeof document !== 'object' || Array.isArray(document) ||
          (revision !== undefined && resource.revision !== revision)) {
        throw new Error('Local Studio did not return the requested design revision.');
      }
      if (expectedContentHash !== undefined && resource.contentHash !== expectedContentHash) throw new Error('Design content hash did not match.');
      return { source, kind: kindOf(source, resource, document), resource, document };
    },

    async history(id) {
      const { source, path } = designReference(id);
      if (source !== 'canvas') throw new Error('SamSketch does not expose revision history.');
      const payload = await request(path + '/' + id + '/history');
      if (payload?.canvas?.id !== id) throw new Error('Local Studio did not return history for this canvas.');
      return { resource: payload.canvas, revisions: listOf(payload, 'revisions') };
    },
  };
}
