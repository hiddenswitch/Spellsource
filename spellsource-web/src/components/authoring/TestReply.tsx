import {sanitizeWorkshopErrorText} from "../../lib/authoring-error-display";
import type {SandboxValidationReport} from "../../lib/authoring-types";
import styles from "./TestReply.module.css";

function duration(ms?: number) {
  return Number.isFinite(ms) ? <small>{ms} ms</small> : null;
}

function Result({name, passed, ms, lines}: {name: string; passed: boolean; ms?: number; lines: string[]}) {
  const label = <>
    <span className={passed ? styles.pass : styles.fail} aria-label={passed ? "Passed" : "Failed"}>{passed ? "✓" : "✗"}</span>
    {" "}{name}{duration(ms)}
  </>;
  return lines.length ? <details>
    <summary>{label}</summary>
    <div className={styles.output}>{lines.map((line, i) => <div key={i}>{sanitizeWorkshopErrorText(line)}</div>)}</div>
  </details> : <div className={styles.leaf}>{label}</div>;
}

export default function TestReply({report}: {report: SandboxValidationReport}) {
  const assertions = report.testAssertions ?? [];
  const cards = Object.entries(report.cardResults ?? {});
  const passed = assertions.filter(test => test.passed).length;
  const status = {PENDING: "Tests pending", PASSED: "Tests passed", FAILED: "Tests failed"}[report.status];
  return <details className={styles.report} data-testid="multimedia-junit-assertions">
    <summary>
      <span className={report.status === "FAILED" ? styles.fail : report.status === "PASSED" ? styles.pass : undefined}>
        {status}{assertions.length > 0 && ` (${passed}/${assertions.length})`}
      </span>
      {duration(report.durationMs)}
    </summary>
    <div className={styles.tree} role="region" aria-label="Test results" tabIndex={0}>
      {assertions.length > 0 && <details open>
        <summary>Tests <small>{assertions.length}</small></summary>
        {[...assertions].sort((a,b) => Number(a.passed) - Number(b.passed)).map((test, i) =>
          <Result key={test.name + i} name={test.name} ms={test.durationMs} passed={test.passed}
            lines={[...(test.message ? [test.message] : []), ...(test.transcript ?? [])]} />)}
      </details>}
      {cards.length > 0 && <details open>
        <summary>Card checks <small>{cards.length}</small></summary>
        {cards.map(([card, result]) => <Result key={card} name={card}
          passed={!result.errors?.length && result.validSchema !== false && result.jitCompiled !== false}
          lines={[...(result.errors ?? []), ...(result.warnings ?? []),
            ...(result.validSchema === false ? ["Schema validation failed"] : []),
            ...(result.jitCompiled === false ? ["Compilation failed"] : []),
            ...(result.fuzzGamesPlayed ? [`${result.fuzzGamesPlayed} simulated games`] : [])]} />)}
      </details>}
      {!cards.length && !assertions.length && <div>{report.status === "PENDING" ? "Waiting for results…" : "No individual results reported."}</div>}
      {report.sandboxBackend && <small>{report.sandboxBackend}</small>}
    </div>
  </details>;
}
