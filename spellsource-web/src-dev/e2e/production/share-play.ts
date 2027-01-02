import { expect, type Page, type Request } from "@playwright/test";

type Operation = "start_shared_match" | "resume_match";

function isSharePlay(request: Request, operation: Operation) {
  if (request.method() !== "POST" || new URL(request.url()).pathname !== "/graphql") return false;
  const body = request.postDataJSON();
  return body?.operationName === "MutateAuthoringSharePlay" && body.variables?.operation === operation;
}

export function countLaunches(page: Page) {
  let count = 0;
  page.on("request", request => {
    if (isSharePlay(request, "start_shared_match")) count++;
  });
  return () => count;
}

// GraphQL wraps the action result as a JSON string. Check both layers before
// reading the seat so a rejected action fails immediately, even on HTTP 200.
export async function waitForSeat(page: Page, operation: Operation) {
  const response = await page.waitForResponse(r => isSharePlay(r.request(), operation), { timeout: 45_000 });
  expect(response.ok(), `${operation} HTTP ${response.status()}`).toBe(true);
  const body = await response.json();
  expect(body.errors?.length ?? 0, `${operation} GraphQL errors`).toBe(0);
  const result = JSON.parse(body.data.mutateAuthoringSharePlay);
  expect(result.status, operation).toBe(200);
  const seat = operation === "resume_match" ? result.session : result.match;
  expect(Boolean(seat?.playerKey), `${operation} returned a player key`).toBe(true);
  return { playerKey: seat.playerKey as string, sessionId: seat.sessionId as string };
}
