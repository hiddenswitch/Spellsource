// Runs in a separate container. Provision over the trusted control plane only.
// Never accept a credential, project selection, URL or GraphQL document over RPC.
import { createServer } from "node:net";
import { once } from "node:events";
import { chmodSync } from "node:fs";
import commands from "./commands.json" with { type: "json" };

export async function bindTurn({ access, user, projectId, verify, bind, signal }) {
    signal.throwIfAborted();
    const claims = await verify(access);
    const hasWorkshopAudience =
        claims?.aud === "spellsource-workshop" ||
        (Array.isArray(claims?.aud) && claims.aud.includes("spellsource-workshop"));
    if (
        !user ||
        !projectId ||
        claims?.sub !== user ||
        !hasWorkshopAudience ||
        !Number.isFinite(claims.exp) ||
        claims.exp * 1000 <= Date.now()
    )
        throw Error("Invalid delegation");
    signal.throwIfAborted();
    const scopes = new Set(typeof claims.scope === "string" ? claims.scope.trim().split(/\s+/).filter(Boolean) : []);
    const session = bind({ access, projectId, user, signal });
    let base,
        submitted = false;
    return async ({ command, input, ...other }) => {
        if (Object.keys(other).length || (command !== "cards apply" && Object.keys(input ?? {}).length))
            return { error: "Unexpected arguments" };
        if (signal.aborted || Date.now() >= claims.exp * 1000) return { error: "Turn expired" };
        if (!input || typeof input !== "object" || Array.isArray(input))
            return { error: "Invalid input" };
        if (!scopes.has("cards:read")) return { error: "Read access required" };
        if (command === "login") return { authorized: true, projectId };
        if (command === "cards list") {
            const { project } = await session.read(commands[command].document, { projectId });
            if (signal.aborted || Date.now() >= claims.exp * 1000) return { error: "Turn expired" };
            if (!project || project.id !== projectId || !project.headRevisionId)
                return { error: "Project unavailable" };
            base = project.headRevisionId;
            return { base, cards: project.head.cardsMap };
        }
        if (command !== "cards apply" || !scopes.has("cards:write"))
            return { error: "Action unavailable" };
        if (!base || input.base !== base || submitted)
            return { error: "Review current revision before submitting" };
        if (
            Object.keys(input).some((k) => !["base", "summary", "cards"].includes(k)) ||
            typeof input.summary !== "string" ||
            !input.summary.trim() ||
            !Array.isArray(input.cards) ||
            !input.cards.length ||
            new Set(input.cards.map((card) => card?.cardKey)).size !== input.cards.length ||
            input.cards.some(
                (c) =>
                    typeof c?.cardKey !== "string" ||
                    !c.cardKey ||
                    !c.cardDesc ||
                    typeof c.cardDesc !== "object" ||
                    Array.isArray(c.cardDesc),
            )
        )
            return { error: "Invalid card batch" };
        // The client never supplies a mutation, raw patch, source or project ID.
        // The adapter must perform Workshop validation and commit against this exact base.
        submitted = true;
        const cards = input.cards.map(({ cardKey, cardDesc }) => ({ cardKey, cardDesc }));
        const result = await session.validateAndCommit(commands[command].document, {
            base,
            summary: input.summary,
            cards,
        });
        if (result.pendingApproval) return { pendingApproval: true };
        return result.applied
            ? { revision: result.newRevisionId, changed: cards.length }
            : { error: "Review revision conflict" };
    };
}

// One request per connection. Mount the socket directory read-only for the
// workspace and give its dedicated group connect permission on the socket.
export async function serve(path, dispatch, signal) {
    signal.throwIfAborted();
    const clients = new Set();
    const server = createServer((socket) => {
        clients.add(socket);
        socket.on("close", () => clients.delete(socket));
        socket.on("error", () => socket.destroy());
        socket.setTimeout(15000, () => socket.destroy());
        let frame = "",
            size = 0;
        socket.setEncoding("utf8");
        socket.on("data", async (chunk) => {
            size += Buffer.byteLength(chunk);
            if (size > 4 * 1024 * 1024) return socket.destroy();
            frame += chunk;
            if (!frame.includes("\n")) return;
            socket.pause();
            let request;
            try {
                request = JSON.parse(frame);
                if (!request || typeof request.command !== "string") throw Error();
            } catch {
                socket.end(JSON.stringify({ error: "Invalid request" }));
                return;
            }
            try {
                signal.throwIfAborted();
                const response = await dispatch(request);
                signal.throwIfAborted();
                socket.end(JSON.stringify(response));
            } catch {
                // Upstream errors and headers never become model-visible responses.
                socket.end(JSON.stringify({ error: "Request interrupted. Check the project revision." }));
            }
        });
    });
    server.maxConnections = 8;
    server.listen(path);
    await once(server, "listening");
    chmodSync(path, 0o660);
    const close = () => {
        server.close();
        for (const socket of clients) socket.destroy();
    };
    server.once("close", () => signal.removeEventListener("abort", close));
    signal.addEventListener("abort", close, { once: true });
    if (signal.aborted) close();
    return server;
}

// Configure the destination in the sidecar image or trusted deployment.
// The CLI cannot supply a URL, operation document, headers or credentials.
export function graphqlTransport({ endpoint, access, projectId, signal, send = fetch }) {
    const url = new URL(endpoint);
    if (
        url.protocol !== "https:" ||
        url.pathname !== "/graphql" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
    )
        throw Error("Invalid GraphQL service");
    const documents = new Set(Object.values(commands).map((c) => c.document));
    return async (query, variables) => {
        signal.throwIfAborted();
        if (!documents.has(query) || variables.projectId !== projectId)
            throw Error("Unknown operation or project");
        const response = await send(url.href, {
            method: "POST",
            redirect: "error",
            cache: "no-store",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + access },
            body: JSON.stringify({ query, variables }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        });
        if (!response.ok) throw Error("GraphQL request failed");
        const body = await response.json();
        if (!body.data || body.errors?.length) throw Error("GraphQL operation failed");
        return body.data;
    };
}
