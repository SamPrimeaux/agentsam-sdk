import type {
  WorkCloudflareEmailActivityEvent,
  WorkCloudflareEmailDestination,
  WorkCloudflareEmailDomainDetail,
  WorkCloudflareEmailOverview,
  WorkCloudflareEmailSendingPreview,
} from "@inneranimalmedia/agentsam-work/contracts";

export type CloudflareEmailPreviewState = {
  overview: WorkCloudflareEmailOverview;
  details: Record<string, WorkCloudflareEmailDomainDetail>;
  destinations: WorkCloudflareEmailDestination[];
  activity: Record<string, WorkCloudflareEmailActivityEvent[]>;
};

const ROUTING_MX = [
  { name: "", type: "MX", content: "route1.mx.cloudflare.net", priority: 7, ttl: 1 },
  { name: "", type: "MX", content: "route2.mx.cloudflare.net", priority: 96, ttl: 1 },
  { name: "", type: "MX", content: "route3.mx.cloudflare.net", priority: 25, ttl: 1 },
];

const destinations: WorkCloudflareEmailDestination[] = [
  { id: "destination-inneranimalclothing", email: "inneranimalclothing@gmail.com", verified: true, created: "2026-09-04T15:20:00.000Z" },
  { id: "destination-meauxbility", email: "meauxbility@gmail.com", verified: true, created: "2026-09-18T13:05:00.000Z" },
  { id: "destination-icloud", email: "sam_primeaux@icloud.com", verified: true, created: "2026-10-02T18:42:00.000Z" },
];

const domainRows: WorkCloudflareEmailOverview["domains"] = [
  { zoneId: "10000000000000000000000000000001", domain: "inneranimalmedia.com", mxState: "cloudflare", mxRecords: ["route1.mx.cloudflare.net", "route2.mx.cloudflare.net", "route3.mx.cloudflare.net"], canSend: true, canReceive: true, verificationStatus: "active" },
  { zoneId: "10000000000000000000000000000002", domain: "iautodidact.org", mxState: "cloudflare", mxRecords: ["route1.mx.cloudflare.net", "route2.mx.cloudflare.net", "route3.mx.cloudflare.net"], canSend: false, canReceive: true, verificationStatus: "active" },
  { zoneId: "10000000000000000000000000000003", domain: "httpsiautodidact.com", mxState: "none", mxRecords: [], canSend: false, canReceive: false, verificationStatus: "active" },
  { zoneId: "10000000000000000000000000000004", domain: "meauxcloud.org", mxState: "external", mxRecords: ["mx1.privateemail.com", "mx2.privateemail.com"], canSend: false, canReceive: false, verificationStatus: "active" },
  { zoneId: "10000000000000000000000000000005", domain: "newiberiachurchofchrist.com", mxState: "cloudflare", mxRecords: ["route1.mx.cloudflare.net", "route2.mx.cloudflare.net", "route3.mx.cloudflare.net"], canSend: false, canReceive: true, verificationStatus: "active" },
  { zoneId: "10000000000000000000000000000006", domain: "pelicanpeptides.com", mxState: "cloudflare", mxRecords: ["route1.mx.cloudflare.net", "route2.mx.cloudflare.net", "route3.mx.cloudflare.net"], canSend: true, canReceive: true, verificationStatus: "active" },
  { zoneId: "10000000000000000000000000000007", domain: "pawloverescue.org", mxState: "cloudflare", mxRecords: ["route1.mx.cloudflare.net", "route2.mx.cloudflare.net", "route3.mx.cloudflare.net"], canSend: false, canReceive: true, verificationStatus: "active" },
  { zoneId: "10000000000000000000000000000008", domain: "anythingfloorsandmore.com", mxState: "cloudflare", mxRecords: ["route1.mx.cloudflare.net", "route2.mx.cloudflare.net", "route3.mx.cloudflare.net"], canSend: false, canReceive: true, verificationStatus: "active" },
];

function routingDns(domain: string) {
  return [
    ...ROUTING_MX.map(record => ({ ...record, name: domain })),
    { name: domain, type: "TXT", content: "v=spf1 include:_spf.mx.cloudflare.net ~all", ttl: 1 },
  ];
}

function innerAnimalRules(domain: string) {
  const rules = [
    { local: "support", action: "forward" as const, destination: destinations[0].email },
    { local: "billing", action: "forward" as const, destination: destinations[0].email },
    { local: "help", action: "forward" as const, destination: destinations[0].email },
    { local: "admin", action: "forward" as const, destination: destinations[1].email },
    { local: "hello", action: "forward" as const, destination: destinations[2].email },
    { local: "dev", action: "forward" as const, destination: destinations[0].email },
    { local: "noreply", action: "drop" as const },
    { local: "sam", action: "forward" as const, destination: destinations[1].email },
    { local: "ceo", action: "forward" as const, destination: destinations[1].email },
    { local: "hey", action: "forward" as const, destination: destinations[1].email },
  ];
  return [
    { id: "rule-catch-all", name: "Catch-all", enabled: true, source: "api", priority: 0, matcher: null, action: { type: "worker" as const, value: [] } },
    ...rules.map((rule, index) => ({
      id: "rule-inneranimal-" + rule.local,
      name: rule.local + "@" + domain,
      enabled: true,
      source: "api",
      priority: (index + 1) * 10,
      matcher: { type: "literal", field: "to", value: rule.local + "@" + domain },
      action: { type: rule.action, value: rule.action === "forward" ? [rule.destination || ""] : [] },
    })),
  ];
}

function makeDetail(row: WorkCloudflareEmailOverview["domains"][number]): WorkCloudflareEmailDomainDetail {
  const enabled = row.canReceive;
  const sendingEnabled = row.canSend;
  const isPrimary = row.domain === "inneranimalmedia.com";
  const rules = isPrimary ? innerAnimalRules(row.domain) : enabled
    ? [{ id: "rule-" + row.zoneId.slice(-4), name: "Catch-all", enabled: true, source: "api", priority: 0, matcher: null, action: { type: "worker" as const, value: [] } }]
    : [];
  const sending = {
    enabled: sendingEnabled,
    name: sendingEnabled ? row.domain : "",
    ...(sendingEnabled ? { dkimSelector: "cf2024-1", returnPathDomain: "bounces." + row.domain, previewEnabled: true } : {}),
  };
  return {
    domain: { zoneId: row.zoneId, domain: row.domain, canSend: row.canSend, canReceive: row.canReceive, verificationStatus: row.verificationStatus },
    routing: { enabled, status: enabled ? "ready" : row.mxState === "external" ? "external" : "disabled", supportSubaddress: isPrimary },
    mx: { state: row.mxState, records: [...row.mxRecords] },
    bounceMxRecords: ["route1.mx.cloudflare.net", "route2.mx.cloudflare.net", "route3.mx.cloudflare.net"],
    sending,
    sendingDomains: sendingEnabled ? [{ ...sending, name: row.domain }] : [],
    rules,
    destinations: destinations.map(item => ({ ...item })),
    routingDnsRecords: enabled ? routingDns(row.domain) : [],
  };
}

function makeActivity(domain: string): WorkCloudflareEmailActivityEvent[] {
  const now = Date.now();
  const records = [
    { hours: 1, from: "orders@shopify.com", to: "orders@" + domain, subject: "New order received", status: "Forwarded", action: "Forwarded", ruleMatched: "orders@" + domain, spf: "pass", dkim: "pass", dmarc: "pass" },
    { hours: 3, from: "website@formspark.io", to: "hello@" + domain, subject: "New website inquiry", status: "Forwarded", action: "Forwarded", ruleMatched: "hello@" + domain, spf: "pass", dkim: "pass", dmarc: "pass" },
    { hours: 6, from: "billing@stripe.com", to: "billing@" + domain, subject: "Your monthly statement is ready", status: "Forwarded", action: "Forwarded", ruleMatched: "billing@" + domain, spf: "pass", dkim: "pass", dmarc: "pass" },
    { hours: 9, from: "digest@updates.mailchimp.com", to: "noreply@" + domain, subject: "Your weekly product digest", status: "Dropped", action: "Dropped", ruleMatched: "noreply@" + domain, spf: "pass", dkim: "pass", dmarc: "pass" },
    { hours: 15, from: "unknown@sender-mail.net", to: "support@" + domain, subject: "Delivery could not be verified", status: "Rejected", action: "Rejected", ruleMatched: "support@" + domain, spf: "fail", dkim: "fail", dmarc: "fail", errorDetail: "The sender did not pass the domain's authentication policy." },
    { hours: 21, from: "notifications@github.com", to: "dev@" + domain, subject: "A repository update is available", status: "Forwarded", action: "Forwarded", ruleMatched: "dev@" + domain, spf: "pass", dkim: "pass", dmarc: "pass" },
  ];
  return records.map((item, index) => ({
    datetime: new Date(now - item.hours * 60 * 60 * 1000).toISOString(),
    from: item.from,
    to: item.to,
    subject: item.subject,
    status: item.status,
    action: item.action,
    ruleMatched: item.ruleMatched,
    messageId: "cf-mail-" + domain.replace(/\W/g, "-") + "-" + (index + 1),
    spf: item.spf,
    dkim: item.dkim,
    dmarc: item.dmarc,
    isSpam: item.status === "Dropped",
    ...(item.errorDetail ? { errorDetail: item.errorDetail } : {}),
  }));
}

export function createCloudflareEmailPreviewState(): CloudflareEmailPreviewState {
  const overview: WorkCloudflareEmailOverview = {
    connection: {
      status: "connected",
      accountId: "preview-cloudflare-account",
      accountLabel: "InnerAnimalMedia",
      missingScopes: [],
      capabilities: ["cloudflare.email.routing", "cloudflare.email.sending", "cloudflare.email.routing.activity"],
    },
    domains: domainRows.map(row => ({ ...row, mxRecords: [...row.mxRecords] })),
  };
  const details = Object.fromEntries(overview.domains.map(row => [row.zoneId, makeDetail(row)]));
  const activity = Object.fromEntries(overview.domains.map(row => [row.zoneId, makeActivity(row.domain)]));
  return { overview, details, destinations: destinations.map(item => ({ ...item })), activity };
}

export function filterCloudflareEmailPreviewActivity(
  events: WorkCloudflareEmailActivityEvent[],
  range: string,
): WorkCloudflareEmailActivityEvent[] {
  const durations: Record<string, number> = {
    "30m": 30 * 60 * 1000,
    "1h": 60 * 60 * 1000,
    "6h": 6 * 60 * 60 * 1000,
    "12h": 12 * 60 * 60 * 1000,
    "24h": 24 * 60 * 60 * 1000,
    "7d": 7 * 24 * 60 * 60 * 1000,
    "30d": 30 * 24 * 60 * 60 * 1000,
  };
  const duration = durations[range] || durations["24h"];
  const since = Date.now() - duration;
  return events.filter(event => new Date(event.datetime).getTime() >= since);
}

export function cloudflareEmailPreviewSendingRecords(domain: string): WorkCloudflareEmailSendingPreview {
  return {
    records: [
      { name: domain, type: "TXT", content: "v=spf1 include:_spf.mx.cloudflare.net ~all", ttl: 1 },
      { name: "cf2024-1._domainkey." + domain, type: "TXT", content: "DKIM public key supplied by Cloudflare", ttl: 1 },
      { name: "bounces." + domain, type: "MX", content: "route1.mx.cloudflare.net", priority: 10, ttl: 1 },
    ],
    errors: [],
  };
}
