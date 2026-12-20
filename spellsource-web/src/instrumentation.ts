export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { setupTracing } = await import("./server/telemetry/tracing");
    setupTracing();
  }
}
