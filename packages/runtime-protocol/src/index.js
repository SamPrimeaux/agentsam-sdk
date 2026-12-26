/**
 * Public entrypoint for the canonical AgentSam runtime system.
 * Domain vocabulary, candidate normalization, selection, adapter registry,
 * and execution clients are owned by this package.
 */
export * from './schema.js';
export * from './daemon.js';
export * from './normalize.js';
export * from './operations.js';
export * from './filesystem.js';
export * from './candidates.js';
export * from './selection.js';
export { dispatch, ADAPTERS } from './dispatch.js';
export { createRuntimeClient, runtimeLane, selectRuntimeConnection } from './client.js';
export { isActiveConnection, isReadyConnection, isLiveEligible } from './eligibility.js';

export { RUNTIME_RPC_PROTOCOL, RuntimeRpcError, createRuntimeRpcClient } from './rpc.js';
