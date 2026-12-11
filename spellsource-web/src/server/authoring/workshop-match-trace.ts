import { randomBytes } from "node:crypto";

const service = "spellsource-workshop";
const allowed = new Set(["workshop.match.start", "workshop.match.steer", "workshop.match.action", "workshop.match.snapshot"]);
const sessionPattern = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function traceId(sessionId: string) {
  if (!sessionPattern.test(sessionId)) throw new Error("Invalid match session.");
  return sessionId.replace(/-/g, "").toLowerCase();
}

/** Actual observed durations of game-server calls. Transport credentials and card contents never enter OTLP. */
export async function recordWorkshopMatchSpan(sessionId: string, operation: string, startMs: number) {
  if (!allowed.has(operation) || !sessionPattern.test(sessionId)) return;
  if (!process.env.KUBERNETES_SERVICE_HOST && !process.env.WORKSHOP_OTLP_ENDPOINT) return;
  const endpoint = process.env.WORKSHOP_OTLP_ENDPOINT || "http://jaeger-production-collector.monitoring.svc.cluster.local:4318/v1/traces";
  const end = Date.now();
  const time = (ms: number) => (BigInt(ms) * 1_000_000n).toString();
  const span = {
    traceId: traceId(sessionId), spanId: randomBytes(8).toString("hex"), name: operation, kind: 3,
    startTimeUnixNano: time(startMs), endTimeUnixNano: time(end),
    attributes: [{key:"spellsource.session.id",value:{stringValue:sessionId}}],
  };
  const body = {resourceSpans:[{resource:{attributes:[{key:"service.name",value:{stringValue:service}}]},
    scopeSpans:[{scope:{name:"spellsource.authoring"},spans:[span]}]}]};
  try {
    const response = await fetch(endpoint,{method:"POST",redirect:"error",headers:{"content-type":"application/json"},
      body:JSON.stringify(body),signal:AbortSignal.timeout(2500)});
    if (!response.ok) console.warn("Workshop trace collector returned",response.status);
  } catch { console.warn("Workshop trace collector unavailable."); }
}

/** The monitoring reader independently verifies the caller's token and match ownership. */
export async function readWorkshopMatchSpans(sessionId: string, accessToken: string) {
  if (!sessionPattern.test(sessionId)) throw new Error("Invalid match session.");
  const base = process.env.WORKSHOP_MATCH_TRACE_URL || "http://workshop-match-reader.monitoring.svc.cluster.local:8080";
  const response = await fetch(new URL("/matches/" + sessionId, base), {
    headers:{Authorization:"Bearer " + accessToken}, redirect:"error", signal:AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error("Match telemetry is temporarily unavailable.");
  const {spans} = await response.json() as {spans:{traceId:string;spanId:string;operation:string;startTimeMicros:number;durationMicros:number}[]};
  return spans;
}
