import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
import type { SandboxValidationReport } from "../../lib/authoring-types";

export default function TestReply({ report }: { report: SandboxValidationReport }) {
  const assertions = report.testAssertions ?? [];
  const passed = assertions.filter(assertion => assertion.passed).length;
  const status = { PENDING: "Tests pending", PASSED: "Tests passed", FAILED: "Tests failed" }[report.status];
  const errors = Object.entries(report.cardResults ?? {}).flatMap(([card, result]) =>
    (result.errors ?? []).map(message => ({card, message}))
  );
  return <details open={report.status === "FAILED"} data-testid="multimedia-junit-assertions">
    <summary>{status}{assertions.length > 0 && ` (${passed}/${assertions.length})`}</summary>
    {assertions.length > 0 && <ul>{assertions.map((assertion, index) => <li key={index}>
      <strong>{assertion.passed ? "Passed" : "Failed"}</strong> {assertion.name}{assertion.message && ` — ${sanitizeWorkshopErrorText(assertion.message)}`}
    </li>)}</ul>}
    {errors.length > 0 && <ul>{errors.map(({card, message}, index) => <li key={index}><strong>{card}</strong>: {message}</li>)}</ul>}
  </details>;
}
