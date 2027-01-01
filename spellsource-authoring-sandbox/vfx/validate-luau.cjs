// Use the exact save path, including hero/minion probes, plan bindings and sprite rasterization.
const {readFileSync} = require("node:fs");
const {compileCardLayoutJson, compileStatusCompanion, prepareVfxHierarchy} = require("../../spellsource-web/src/server/authoring/luau-vfx-compiler.ts");

async function validate() {
  const {spec, status, cardLayoutJson, probeTargetCardId, spellCardId} = JSON.parse(readFileSync(0, "utf8"));
  if (cardLayoutJson !== undefined) {
    const {compiledJson, validation} = await compileCardLayoutJson(cardLayoutJson);
    // Private IPC to the local renderer. Never persist the compiled layout in the study.
    console.log(JSON.stringify({compiledJson, luauValidation: validation}));
    return;
  }
  const {validation, spec: prepared} = status
    ? await compileStatusCompanion(status)
    : await prepareVfxHierarchy(spec, undefined, probeTargetCardId, spellCardId);
  // Keep bytecode out of the editable hierarchy and out of the model's context.
  console.log(JSON.stringify({luauValidation: validation, sheets: prepared?.inlineTextures}));
}

validate().catch(error => {
  console.log(JSON.stringify({error: error.message}));
  process.exitCode = 1;
});
