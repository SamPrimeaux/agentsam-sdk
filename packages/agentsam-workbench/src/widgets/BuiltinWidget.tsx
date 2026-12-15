import { DailyScriptureWidget } from './DailyScriptureWidget';
import { MediaWidget } from './MediaWidget';
import { CountdownWidget } from './CountdownWidget';
import { QueueDepthWidget } from './QueueDepthWidget';
import { ClockWidget } from './ClockWidget';
import { CalculatorWidget } from './CalculatorWidget';
import type { AgentSamWidgetDataHost, AgentSamWidgetProviderData } from '@inneranimalmedia/agentsam-contracts/widgets';
import { ProviderWidget } from './ProviderWidgets';

import { PullRequestSummaryWidget, ReleaseReadinessWidget } from './ReleaseWidgets';

import { CreativeEntryWidget, ArtifactPreviewWidget, type CreativeWidgetHost } from './CreativeWidgets';
import { creativeWidgetEntry } from './creative-covers';
import { AskAgentSamWidget } from './AskAgentSamWidget';
import type { AskAgentSamHost } from './ask-agentsam';

export interface BuiltinWidgetProps {
  widgetId: string;
  compact?: boolean;
  creativeHost?: CreativeWidgetHost;
  askHost?: AskAgentSamHost;
  dataHost?: AgentSamWidgetDataHost;
  configuration?: Record<string, unknown>;
  /** Host-resolved provider data (read-only). When set, provider widgets render it instead of fetching. */
  data?: AgentSamWidgetProviderData;
  /** Loads queue history through the host when `data` is supplied. */
  onLoadHistory?: (queueId: string) => Promise<AgentSamWidgetProviderData>;
  interactive?: boolean;
}

export function BuiltinWidget({
  widgetId,
  compact = false,
  creativeHost,
  askHost,
  dataHost,
  configuration = {},
  data,
  onLoadHistory,
  interactive = true,
}: BuiltinWidgetProps) {
  if (data && (widgetId === 'github-activity' || widgetId === 'google-drive-recent' || widgetId === 'cloudflare-resources'))
    return <ProviderWidget widgetId={widgetId} data={data} compact={compact} />;
  if (widgetId === 'ask-agentsam') return <AskAgentSamWidget host={askHost} compact={compact} />;
  if (widgetId === 'daily-scripture') return <DailyScriptureWidget dataHost={dataHost} interactive={interactive} />;
  if (widgetId === 'media') return <MediaWidget configuration={configuration} />;
  if (widgetId === 'artifact-preview') return <ArtifactPreviewWidget host={creativeHost} configuration={configuration} />;
  if (creativeWidgetEntry(widgetId)) return <CreativeEntryWidget widgetId={widgetId} host={creativeHost} />;
  if (widgetId === 'pull-request-summary') return <PullRequestSummaryWidget dataHost={dataHost} />;
  if (widgetId === 'release-readiness') return <ReleaseReadinessWidget dataHost={dataHost} />;
  if (widgetId === 'queues') return <QueueDepthWidget compact={compact} interactive={interactive} data={data} onLoadHistory={onLoadHistory} />;
  if (widgetId === 'clock') return <ClockWidget compact={compact} defaultTimeZone={typeof configuration.timeZone === 'string' ? configuration.timeZone : ''} />;
  if (widgetId === 'calculator') return <CalculatorWidget />;
  if (widgetId === 'countdown') {
    const requested = Number(configuration.durationMs);
    const durationMs = Number.isFinite(requested) && requested > 0
      ? requested
      : 5 * 60_000;
    return <CountdownWidget durationMs={durationMs} compact={compact} />;
  }
  return null;
}
