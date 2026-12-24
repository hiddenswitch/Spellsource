// Only the idempotent build descriptor read can be retried here. A second
// createUnityInstance can allocate a second heap or open a second session.
export async function readBuildDescriptor(url: string, signal: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    if (signal.aborted) throw new DOMException("Build request cancelled", "AbortError");
    try {
      const response = await fetch(url, {cache: "no-store", signal});
      if (attempt === 2 || ![502, 503, 504].includes(response.status)) return response;
    } catch (error) {
      if (signal.aborted || attempt === 2 || !(error instanceof TypeError)) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 250 : 750));
  }
}
