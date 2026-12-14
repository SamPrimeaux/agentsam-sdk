/** Editor presentation lives here; filesystem and language servers belong to host adapters. */
export * from './model.js';
export { workspaceDocumentUri, disposeWorkspaceModels } from './workspace.js';
export type { WorkspaceDocumentIdentity } from './workspace.js';
export { AgentSamMonacoEditor, AgentSamMonacoDiffEditor, defineAgentSamEditorTheme } from './editor.js';
export type { AgentSamEditorDocument, AgentSamEditorPalette, AgentSamMonacoThemeData, AgentSamEditorSelection, AgentSamEditorDiagnostic, AgentSamMonacoEditorProps, AgentSamMonacoDiffEditorProps } from './editor.js';
