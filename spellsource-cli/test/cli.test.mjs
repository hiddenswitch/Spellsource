import { readFileSync } from "node:fs";
import { graphql, buildSchema } from "graphql";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createConnection } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import * as oidc from "openid-client";
import { exchange, deviceLogin } from "../host.mjs";
import { bindTurn, serve, graphqlTransport } from "../sidecar.mjs";

// Simulated provisioning. Only the delegated access token crosses to the sidecar.
async function openTurn({ config, subject, grant, ...turn }) {
    const access = await exchange(config, subject, grant);
    return bindTurn({ ...turn, access });
}

const cwd = fileURLToPath(new URL("../", import.meta.url));
const controller = new AbortController();
const config = new oidc.Configuration(
    { issuer: "https://issuer.invalid", token_endpoint: "https://issuer.invalid/token" },
    "workshop-host",
    "example",
);
config[oidc.customFetch] = async (url, options) => {
    const form = new URLSearchParams(options.body);
    assert.equal(form.get("subject_token"), "test-session");
    assert.equal(form.get("audience"), "spellsource-workshop");
    assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:token-exchange");
    return Response.json({
        access_token: "test-delegation",
        expires_in: 60,
        token_type: "Bearer",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
    });
};
const projectId = "10000000-0000-4000-a000-000000000001",
    base = "10000000-0000-4000-a000-000000000002";
const options = {
    config,
    user: "owner",
    subject: "test-session",
    projectId,
    signal: controller.signal,
    verify: async (token) => {
        assert.equal(token, "test-delegation");
        return {
            sub: "owner",
            aud: "spellsource-workshop",
            scope: "cards:read cards:write",
            exp: Date.now() / 1000 + 60,
        };
    },
    bind: ({ access, projectId: id }) => {
        assert.equal(access, "test-delegation");
        assert.equal(id, projectId);
        const schema = buildSchema(readFileSync(cwd + "schema.graphql", "utf8"));
        const cardsMap = Object.fromEntries(
            Array.from({ length: 37 }, (_, i) => [
                "card_" + i,
                {
                    cardDesc: {
                        type: i === 36 ? "SPELL" : "MINION",
                        baseManaCost: 3,
                    },
                },
            ]),
        );
        const rootValue = {
            authoringProjectById({ id }) {
                assert.equal(id, projectId);
                return {
                    id,
                    title: "Example",
                    headRevisionId: base,
                    authoringRevisionByHeadRevisionId: { revisionNumber: 35, cardsMap },
                };
            },
            commitProjectPatch({ input }) {
                assert.equal(input.projectId, projectId);
                assert.equal(input.expectedBaseRevisionId, base);
                assert.equal(input.source, "CHAT_TOOL");
                assert.equal(input.cardsPatch.length, 36);
                for (const op of input.cardsPatch) {
                    const key = op.path.split("/")[2];
                    assert.equal(cardsMap[key].cardDesc.type, "MINION");
                    assert.equal(op.value.cardDesc.baseManaCost, 2);
                    cardsMap[key] = op.value;
                }
                assert.equal(cardsMap.card_36.cardDesc.baseManaCost, 3);
                return {
                    commitProjectPatchResult: {
                        applied: true,
                        newRevisionId: "next",
                        revisionNumber: 36,
                    },
                };
            },
        };
        async function execute(source, variableValues) {
            const { data, errors } = await graphql({ schema, source, rootValue, variableValues });
            assert.equal(errors, undefined, errors?.[0]?.message);
            return data;
        }
        return {
            read: execute,
            // Fixture for existing card keys only. Production must use ToolCore preparation.
            validateAndCommit: async (doc, { base, summary, cards }) => {
                const patches = cards.map(({ cardKey, cardDesc }) => ({
                    op: "replace",
                    path: "/cards_map/" + cardKey,
                    value: { ...cardsMap[cardKey], cardDesc },
                }));
                const result = await execute(doc, { projectId, base, summary, cards: patches });
                return result.commitProjectPatch.commitProjectPatchResult;
            },
        };
    },
};
test("pinned schema and operations regenerate without network", () => {
    execFileSync(process.execPath, ["generate.mjs", "--check"], { cwd });
});
test("headless CLI runs as a child with only a private pipe and no bearer", async (t) => {
    const dir = mkdtempSync(tmpdir() + "/spellsource-test-"),
        path = dir + "/turn.sock";
    const rpc = await openTurn(options);
    const server = await serve(path, rpc, controller.signal);
    t.after(() => {
        server.close();
        rmSync(dir, { force: true, recursive: true });
    });
    async function run(command, input = {}) {
        const child = spawn(process.execPath, ["bin/spellsource", ...command.split(" ")], {
            cwd,
            env: { SPELLSOURCE_RPC: path },
        });
        let output = "";
        child.stdout.on("data", (data) => (output += data));
        child.stdin.end(JSON.stringify(input));
        const [code] = await once(child, "close");
        assert.doesNotMatch(output, /test-session|test-delegation/);
        assert.equal(code, 0, output);
        return JSON.parse(output);
    }
    assert.deepEqual(await run("login"), { authorized: true, projectId });
    async function script(args) {
        const child = spawn("python3", ["-I", "examples/batch.py", ...args], {
            cwd,
            env: { PATH: cwd + "bin:" + process.env.PATH, SPELLSOURCE_RPC: path },
        });
        let output = "";
        child.stdout.on("data", (data) => (output += data));
        const [code] = await once(child, "close");
        assert.equal(code, 0, output);
        assert.ok(output.length < 100);
        return JSON.parse(output);
    }
    assert.deepEqual(await script([]), { base, preview: 36 });
    assert.deepEqual(await script(["--apply"]), { revision: "next", changed: 36 });
    assert.match((await rpc({ command: "cards apply", input: { base } })).error, /revision/);
});
test("wrong user, audience, expiry or a refused exchange never opens a session", async () => {
    for (const claims of [{ sub: "elsewhere" }, { aud: "other" }, { exp: 0 }]) {
        await assert.rejects(
            openTurn({ ...options, verify: async (t) => ({ ...(await options.verify(t)), ...claims }) }),
            /Invalid delegation/,
        );
    }
    await assert.rejects(
        openTurn({
            ...options,
            grant: async () => {
                throw Error("declined");
            },
        }),
        /declined/,
    );
});
test("reject arbitrary requests, other projects, stale bases and duplicate keys", async () => {
    const run = await openTurn(options);
    await run({ command: "cards list", input: {} });
    const card = { cardKey: "one", cardDesc: { type: "MINION" } };
    const data = { base, cards: [card], summary: "example" };
    assert.ok((await run({ command: "graphql", input: {} })).error);
    for (const patch of [{ projectId: "other" }, { base: "old" }, { cards: [card, card] }]) {
        assert.ok((await run({ command: "cards apply", input: { ...data, ...patch } })).error);
    }
});
test("read-only and cancelled turns cannot submit", async () => {
    const stop = new AbortController();
    const run = await openTurn({
        ...options,
        signal: stop.signal,
        verify: async (t) => ({ ...(await options.verify(t)), scope: "cards:read" }),
    });
    await run({ command: "cards list", input: {} });
    assert.equal((await run({ command: "cards apply", input: {} })).error, "Action unavailable");
    stop.abort();
    assert.equal((await run({ command: "cards list", input: {} })).error, "Turn expired");
});
test("desktop login uses the public device grant and PKCE without a client secret", async () => {
    const config = new oidc.Configuration(
        {
            issuer: "https://issuer.invalid",
            device_authorization_endpoint: "https://issuer.invalid/device",
            token_endpoint: "https://issuer.invalid/token",
        },
        "spellsource-cli",
        undefined,
        oidc.None(),
    );
    let challenge, shown;
    config[oidc.customFetch] = async (url, options) => {
        const form = new URLSearchParams(options.body);
        assert.equal(form.get("client_id"), "spellsource-cli");
        assert.equal(form.has("client_secret"), false);
        if (String(url).endsWith("/device")) {
            challenge = form.get("code_challenge");
            assert.equal(form.get("code_challenge_method"), "S256");
            return Response.json({
                device_code: "device",
                user_code: "DISPLAY",
                verification_uri: "https://issuer.invalid/verify",
                expires_in: 60,
                interval: 1,
            });
        }
        assert.equal(form.get("device_code"), "device");
        assert.equal(await oidc.calculatePKCECodeChallenge(form.get("code_verifier")), challenge);
        return Response.json({ access_token: "test-desktop", expires_in: 60, token_type: "Bearer" });
    };
    const tokens = await deviceLogin(
        "https://issuer.invalid",
        (...args) => {
            shown = args;
        },
        async () => config,
    );
    assert.deepEqual(shown, ["https://issuer.invalid/verify", "DISPLAY"]);
    assert.equal(tokens.access_token, "test-desktop");
});

test("a lost acknowledgement cannot replay a dispatched batch", async () => {
    let writes = 0;
    const run = await openTurn({
        ...options,
        bind: (args) => ({
            ...options.bind(args),
            validateAndCommit: async () => {
                writes++;
                throw Error("Connection lost");
            },
        }),
    });
    await run({ command: "cards list", input: {} });
    const request = {
        command: "cards apply",
        input: { base, summary: "update", cards: [{ cardKey: "card_1", cardDesc: { type: "MINION" } }] },
    };
    await assert.rejects(run(request), /Connection lost/);
    assert.ok((await run(request)).error);
    assert.equal(writes, 1);
});

test("approval is a pending result and cannot be bypassed by repeating apply", async () => {
    const run = await openTurn({
        ...options,
        bind: (args) => ({
            ...options.bind(args),
            validateAndCommit: async () => ({ pendingApproval: true }),
        }),
    });
    await run({ command: "cards list", input: {} });
    const request = {
        command: "cards apply",
        input: { base, summary: "update", cards: [{ cardKey: "card_1", cardDesc: { type: "MINION" } }] },
    };
    assert.deepEqual(await run(request), { pendingApproval: true });
    assert.ok((await run(request)).error);
});

test("sidecar hides upstream errors, rejects client credentials and closes with its turn", async (t) => {
    const dir = mkdtempSync(tmpdir() + "/spellsource-test-");
    const path = dir + "/turn.sock";
    const stop = new AbortController();
    const run = await openTurn({
        ...options,
        signal: stop.signal,
        bind: () => ({
            read: () => {
                throw Error("test-delegation");
            },
        }),
    });
    const server = await serve(path, run, stop.signal);
    t.after(() => {
        stop.abort();
        rmSync(dir, { recursive: true, force: true });
    });
    async function ask(request) {
        const client = createConnection(path);
        client.write(JSON.stringify(request) + "\n");
        let data = "";
        for await (const part of client) data += part;
        assert.doesNotMatch(data, /test-session|test-delegation/);
        return JSON.parse(data);
    }
    const read = { command: "cards list", input: {} };
    assert.match((await ask({ ...read, authorization: "test-session" })).error, /Unexpected/);
    assert.match((await ask(read)).error, /interrupted/);
    const closed = once(server, "close");
    stop.abort();
    await closed;
    assert.equal(server.listening, false);
});

test("only the sidecar attaches the delegated bearer to the configured GraphQL operation", async () => {
    const endpoint = "https://graphql.invalid/graphql";
    const send = async (url, options) => {
        assert.equal(url, endpoint);
        if (!options.headers?.Authorization) return new Response(null, { status: 401 });
        assert.equal(options.headers.Authorization, "Bearer test-delegation");
        assert.equal(options.redirect, "error");
        const { query, variables } = JSON.parse(options.body);
        assert.match(query, /query CardsList/);
        assert.deepEqual(variables, { projectId });
        return Response.json({
            data: { project: { id: projectId, headRevisionId: base, head: { cardsMap: {} } } },
        });
    };
    assert.equal((await send(endpoint, {})).status, 401);
    let transport;
    const run = await openTurn({
        ...options,
        bind: (context) => {
            transport = graphqlTransport({ ...context, endpoint, send });
            return { read: transport };
        },
    });
    assert.deepEqual(await run({ command: "cards list", input: {} }), { base, cards: {} });
    await assert.rejects(
        transport("query Other { query { __typename } }", { projectId }),
        /Unknown operation/,
    );
});

test("Keycloak array audience claims and scoped exchanges work, while invalid scopes and audiences fail", async () => {
    const run = await openTurn({
        ...options,
        verify: async (t) => ({ ...(await options.verify(t)), aud: ["account", "spellsource-workshop"] }),
    });
    assert.deepEqual(await run({ command: "login", input: {} }), { authorized: true, projectId });
    await assert.rejects(
        openTurn({
            ...options,
            verify: async (t) => ({ ...(await options.verify(t)), aud: ["account", "other"] }),
        }),
        /Invalid delegation/,
    );
    let requestedScope;
    const readOnlyToken = await exchange(
        config,
        "test-session",
        async (_cfg, _grant, params) => {
            requestedScope = params.scope;
            return {
                access_token: "test-readonly",
                token_type: "Bearer",
                issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
            };
        },
        { scope: "cards:read" },
    );
    assert.equal(readOnlyToken, "test-readonly");
    assert.equal(requestedScope, "cards:read");
    await assert.rejects(
        exchange(config, "test-session", undefined, { scope: "cards:read admin" }),
        /Invalid delegation scope/,
    );
});

test("after a lost write acknowledgement, cards list observes the committed revision without allowing replay", async () => {
    let head = base;
    let writes = 0;
    const run = await openTurn({
        ...options,
        bind: (args) => ({
            ...options.bind(args),
            read: async () => ({ project: { id: projectId, headRevisionId: head, head: { cardsMap: {} } } }),
            validateAndCommit: async () => {
                writes++;
                head = "committed-rev";
                throw Error("Socket closed before response");
            },
        }),
    });
    assert.deepEqual(await run({ command: "cards list", input: {} }), { base, cards: {} });
    const applyReq = {
        command: "cards apply",
        input: { base, summary: "update", cards: [{ cardKey: "card_1", cardDesc: { type: "MINION" } }] },
    };
    await assert.rejects(run(applyReq), /Socket closed/);
    // Runner recovers by reading current head revision, then still cannot replay apply in the same turn.
    assert.deepEqual(await run({ command: "cards list", input: {} }), { base: "committed-rev", cards: {} });
    assert.match((await run({ ...applyReq, input: { ...applyReq.input, base: "committed-rev" } })).error, /revision/);
    assert.equal(writes, 1);
});
