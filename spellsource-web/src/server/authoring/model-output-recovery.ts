import { NoObjectGeneratedError } from "ai";
import { recordFailure } from "../telemetry/tracing";

/** A model can continue producing JSON whitespace forever without hitting a
 * transport idle timeout. Count across packets, independently for each call. */
export class ToolInputProgress {
  private blank = new Map<string, number>();

  stalled(id: string, delta: string) {
    let consecutive = this.blank.get(id) ?? 0;
    for (const char of delta) {
      consecutive = " \r\n\t".includes(char) ? consecutive + 1 : 0;
      if (consecutive >= 2048) return true;
    }
    this.blank.set(id, consecutive);
    return false;
  }
}

/** Only the generation/validation phase can be retried. Never wrap tool
 * execution, authorization decisions, persistence or transport failures. */
export class InvalidModelOutput extends Error {}

export async function generateValidated<T>(
  generate: (correction: string) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted();
  try {
    return await generate("");
  } catch (error) {
    signal?.throwIfAborted();
    const malformed =
      error instanceof InvalidModelOutput ||
      (NoObjectGeneratedError.isInstance(error) &&
        (error.finishReason === "stop" || error.finishReason === "length") &&
        !!error.text?.trim());
    if (!malformed) throw error;
    recordFailure(error);
    return generate(
      "\nThe previous output was incomplete or malformed. Return a concise, complete response matching the requested schema exactly."
    );
  }
}
