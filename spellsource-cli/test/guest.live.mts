// Explicit live QA only. This exercises the socket and real mutation with a
// disposable guest, separately from the Keycloak exchange contract tests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, graphqlTransport } from "../sidecar.mjs";
import { readFileSync } from "node:fs";
const commands = JSON.parse(readFileSync(new URL("../commands.json", import.meta.url), "utf8"));
import consistency from "../../spellsource-web/src/lib/card-consistency";
import patching from "../../spellsource-web/src/server/authoring/core/rfc6902-patch";

const { validateAndNormalizeCardDesc } = consistency;
const { cardEntryPatches } = patching;
const endpoint = "https://graphql.spellsource.com/graphql";
if (process.env.SPELLSOURCE_LIVE_GUEST !== "1") throw Error("Set SPELLSOURCE_LIVE_GUEST=1 to create a test project");
const control = new AbortController();
async function qa(query: string, variables = {}, access?: string) {
    const response = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers: { "Content-Type": "application/json", ...(access ? { Authorization: "Bearer " + access } : {}) },
        body: JSON.stringify({ query, variables }),
    });
    const body = await response.json();
    if (!response.ok || body.errors?.length) throw Error("Guest fixture operation failed");
    return body.data;
}
const guest = await qa('mutation {createAccount(input:{guest:true,decks:true,email:"",username:"",password:""}) {accessToken{token}}}');
const access = guest.createAccount.accessToken.token;
const dir = await mkdtemp(join(tmpdir(), "workshop-"));
const socket = join(dir, "turn.sock");
async function cli(operation: string, input = {}) {
    const runner = spawn(process.execPath, [fileURLToPath(new URL("../bin/spellsource", import.meta.url)), "cards", operation], {
        cwd: dir,
        env: { SPELLSOURCE_RPC: socket },
        stdio: ["pipe", "pipe", "inherit"],
    });
    runner.stdin.end(JSON.stringify(input));
    let output = "";
    for await (const chunk of runner.stdout) output += chunk;
    assert(!output.includes(access));
    return JSON.parse(output);
}
const init = await qa("mutation QA($input:InitializeAuthoringProjectInput!){initializeAuthoringProject(input:$input){authoringProject{id headRevisionId}}}", { input: { title: "CLI smoke test", scope: "SINGLE_CARD", initialCardsMap: {} } }, access);
const { id: projectId, headRevisionId: base } = init.initializeAuthoringProject.authoringProject;
try {
    const send = graphqlTransport({ endpoint, access, projectId, signal: control.signal });
    // Only this fixed fixture may be submitted to the disposable project.
    const cards = Array.from({ length: 36 }, (_, i) => ({
        cardKey: "minion_test_" + i,
        cardDesc: { name: "Sample " + i, type: "MINION", baseManaCost: 1, baseAttack: 1, baseHp: 2 },
    }));
    const batch = { cards, base, summary: "CLI integration check" };
    let committed = false;
    await serve(
        socket,
        async ({ command, input }) => {
            if (command === "cards list") {
                const { project } = await send(commands[command].document, { projectId });
                return { base: project.headRevisionId, cards: project.head.cardsMap };
            }
            if (command !== "cards apply" || committed) return { error: "Action unavailable" };
            assert.deepEqual(input, batch);
            const patches = cards.map(({ cardKey, cardDesc }) => {
                const checked = validateAndNormalizeCardDesc(cardKey, cardDesc);
                assert.equal(checked.errors.length, 0);
                return { op: "add" as const, path: "/cards_map/" + cardKey, value: { cardKey, cardDesc: checked.normalizedCardDesc } };
            });
            committed = true;
            const result = await send(commands[command].document, { projectId, base, cards: cardEntryPatches(patches), summary: batch.summary });
            return { revision: result.commitProjectPatch.commitProjectPatchResult.newRevisionId };
        },
        control.signal,
    );
    assert.equal((await cli("list")).base, base);
    const { revision } = await cli("apply", batch);
    assert(revision && revision !== base);
    const result = await cli("list");
    assert.equal(result.base, revision);
    assert.equal(Object.keys(result.cards).length, cards.length);
    for (const card of cards) assert.equal(result.cards[card.cardKey].cardDesc.name, card.cardDesc.name);
    console.log("Verified one revision with 36 card entries");
} finally {
    control.abort();
    await rm(dir, { recursive: true, force: true });
    const archived = await qa("mutation QA($input:UpdateAuthoringProjectByIdInput!){updateAuthoringProjectById(input:$input){authoringProject{isArchived}}}", { input: { id: projectId, authoringProjectPatch: { isArchived: true } } }, access);
    assert(archived.updateAuthoringProjectById.authoringProject.isArchived);
    console.log("Archived test project");
}
