export type HealthOperation = {domain:string;operation:string;samples:number;failures:number;duration_ms:number|null};
export type HealthTimelinePoint = {bucket:string;events:number;failures:number};
export type HealthRank = "failures" | "samples";

export function failurePercent(failures: number, events: number): number | null {
  if (!Number.isFinite(events) || events <= 0 || !Number.isFinite(failures) || failures < 0 || failures > events) return null;
  return failures / events * 100;
}

/** Position observed buckets by elapsed time; absent buckets stay unmeasured. */
export function plotHealthTimeline(input: HealthTimelinePoint[]) {
  const points = input.flatMap(row => {
    const time = Date.parse(row.bucket);
    return Number.isFinite(time) && Number.isFinite(row.events) && row.events >= 0 ?
      [{...row,time,rate:failurePercent(row.failures,row.events)}] : [];
  }).sort((a,b) => a.time-b.time);
  if (!points.length) return [];
  const first = points[0].time, last = points[points.length-1].time;
  return points.map(point => ({...point, position:last === first ? 50 : 3 + 94*(point.time-first)/(last-first)}));
}

/** The API supplies a bounded list. Rankings are explicitly within that list. */
export function rankHealthOperations(rows: HealthOperation[], metric: HealthRank, limit = 5) {
  return rows.filter(row => Number.isFinite(row[metric]) && row[metric] > 0)
    .slice().sort((a,b)=>b[metric]-a[metric] || b.samples-a.samples || a.operation.localeCompare(b.operation)).slice(0,limit);
}

export function readableOperation(name: string) {
  return name.replace(/^agentsam_/, "").replace(/[_.]+/g, " ");
}
