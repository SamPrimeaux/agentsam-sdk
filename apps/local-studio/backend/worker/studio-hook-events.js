/** Server-owned event catalog shared by settings and the lifecycle ingress. */
export const LOCAL_HOOK_EVENTS = Object.freeze([
  'agentsam.session_start','agentsam.session_end','agentsam.agent_stop',
]);
export const STUDIO_HOOK_EVENT_OPTIONS=Object.freeze([
  {value:'workflow.started',label:'When a workflow starts',detail:'Runs after a published workflow begins.',trigger:'start'},
  {value:'workflow.completed',label:'When a workflow completes',detail:'Runs after a successful workflow.',trigger:'stop'},
  {value:'workflow.failed',label:'When a workflow fails',detail:'Runs after a workflow records a failed run.',trigger:'error'},
  ...LOCAL_HOOK_EVENTS.map((value,index)=>({value,trigger:'Notification',dispatchTrigger:value,
    label:['When an AgentSam session starts','When an AgentSam session ends','When an AgentSam agent stops'][index],
    detail:'Receives minimal lifecycle metadata from a signed-in AgentSam CLI.'})),
  ...[
    ['webhook.test','Cloudflare Zero Trust test'],
    ['webhook.received','Cloudflare generic webhook'],
    ['expiring_service_token_alert','Cloudflare Access token expiration'],
    ['tunnel_health_event','Cloudflare Tunnel health'],
    ['billing_budget_alert','Cloudflare billing budget'],
    ['image_resizing_notification','Cloudflare Images alert'],
    ['stream_live_notifications','Cloudflare Stream live alert'],
    ['workers_observability_real_time_issue','Cloudflare Workers issue'],
  ].map(([event,label])=>({value:'cloudflare.'+event,trigger:'Notification',dispatchTrigger:'cloudflare.'+event,label,detail:'Runs after the configured Cloudflare inbound webhook authenticates this event.'})),
]);
