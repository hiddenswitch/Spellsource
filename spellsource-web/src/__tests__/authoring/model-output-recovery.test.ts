/** @jest-environment node */
import { NoObjectGeneratedError } from "ai";
import {
  generateValidated,
  InvalidModelOutput,
  ToolInputProgress,
} from "../../server/authoring/model-output-recovery";

test("whitespace is counted per unfinished call, across arbitrary packet boundaries", () => {
  const progress = new ToolInputProgress();
  expect(progress.stalled("one", " ".repeat(1900))).toBe(false);
  expect(progress.stalled("two", " ".repeat(1900))).toBe(false);
  expect(progress.stalled("one", "x".repeat(50000) + " ".repeat(1600))).toBe(false);
  expect(progress.stalled("two", "\r\n\t ".repeat(37))).toBe(true);
  expect(progress.stalled("one", "\n".repeat(448) + "x")).toBe(true);
});

const broken = (finishReason: "content-filter" | "length" | "stop") =>
  new NoObjectGeneratedError({
    text: '{"value":',
    response: {} as never,
    usage: {} as never,
    finishReason,
  });
test.each([broken("stop"), broken("length"), new InvalidModelOutput("missing rows")])(
  "a correctable structured result gets one correction",
  async (error) => {
    const generate = jest.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(false);
    await expect(generateValidated(generate)).resolves.toBe(false);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0]).toContain("malformed");
  }
);
test.each([
  broken("content-filter"),
  new Error("unauthorized"),
  new Error("write timed out"),
  new SyntaxError("bug"),
])("a terminal or uncertain failure is propagated unchanged", async (error) => {
  const generate = jest.fn().mockRejectedValue(error);
  await expect(generateValidated(generate)).rejects.toBe(error);
  expect(generate).toHaveBeenCalledTimes(1);
});
test("a refusal is final and repeated bad output stops after one correction", async () => {
  const declined = jest.fn().mockResolvedValue({ authorized: false });
  expect(await generateValidated(declined)).toEqual({ authorized: false });
  expect(declined).toHaveBeenCalledTimes(1);
  const malformed = jest.fn().mockRejectedValue(broken("stop"));
  await expect(generateValidated(malformed)).rejects.toThrow();
  expect(malformed).toHaveBeenCalledTimes(2);
});
test("cancel during generation prevents a correction", async () => {
  const abort = new AbortController();
  const generate = jest.fn(async () => {
    abort.abort();
    throw broken("stop");
  });
  await expect(generateValidated(generate, abort.signal)).rejects.toHaveProperty("name", "AbortError");
  expect(generate).toHaveBeenCalledTimes(1);
});
