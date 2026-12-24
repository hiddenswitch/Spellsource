import {revisionCards} from "../../lib/revision-cards";
import {unityDiagnostics,unityFailureHandler,redactClientDiagnostic} from "../../lib/workshop-client-error";

test("resuming mixed revision entries preserves raw cards and isolates invalid rows from the chooser", () => {
  const input = {a:{name:"A",type:"SPELL"}, b:{cardKey:"b",cardDesc:{name:"B"},artHash:"art"}, c:null, d:{}, tests_map:{test:{}}};
  const view = revisionCards(JSON.stringify(input), true);
  expect(Object.values(view).map(row => row.cardDesc.name)).toEqual(["A","B"]);
  expect(view.b.artHash).toBe("art");
  expect(revisionCards(input)).toHaveProperty("tests_map");
  expect(input.a).not.toHaveProperty("cardDesc");
});
test("Unity diagnostics are quiet, bounded, and do not duplicate fatal or GraphQL errors", () => {
  const report = jest.fn(), fatal = jest.fn();
  const logs = unityDiagnostics(report, fatal);
  logs.print();
  for (const line of ["PlatformGetStacktrace","GraphQL error: failed","@https://example.org/game.wasm","socket closed","socket closed","abort(out of memory)"]) logs.printErr(line);
  expect(fatal).toHaveBeenCalledTimes(1);
  expect(report.mock.calls).toEqual([["socket closed"]]);
  for (let n=0; n<20; n++) logs.printErr(String(n));
  expect(report).toHaveBeenCalledTimes(6);
  expect(redactClientDiagnostic('wss://example.org/subscriptions?accessToken=private {"Authorization":"Bearer private"} playerSecret=private')).not.toContain("private");
});

test.each([true, false])("OOM reports once with a loader stack when available (%s)", withStack => {
  jest.useFakeTimers();
  try {
    const report = jest.fn(), show = jest.fn();
    const fail = unityFailureHandler(show, report);
    const logs = unityDiagnostics(report, message => fail("unity.boot", message));
    logs.printErr("OOM");
    const abort = 'abort("OOM") at Error\n    at abort (webgl.framework.js:2:19)';
    if (withStack) fail("unity.boot", abort);
    jest.runAllTimers();
    expect(report.mock.calls).toEqual([["unity.boot", withStack ? abort : "OOM"]]);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(expect.stringContaining("ran out of memory"));
  } finally {
    jest.useRealTimers();
  }
});
