// Trusted side only. Never copy this process or its configuration into the pod.
import * as oidc from "openid-client";
import commands from "./commands.json" with { type: "json" };

export async function deviceLogin(issuer, show, discover = oidc.discovery) {
    const config = await discover(new URL(issuer), "spellsource-cli", undefined, oidc.None());
    const verifier = oidc.randomPKCECodeVerifier();
    const device = await oidc.initiateDeviceAuthorization(config, {
        scope: "openid",
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: "S256",
    });
    show(device.verification_uri, device.user_code);
    return oidc.pollDeviceAuthorizationGrant(config, device, { code_verifier: verifier });
}

const tokenType = "urn:ietf:params:oauth:token-type:access_token";
export async function exchange(config, subject, grant = oidc.genericGrantRequest) {
    const result = await grant(config, "urn:ietf:params:oauth:grant-type:token-exchange", {
        subject_token: subject,
        subject_token_type: tokenType,
        requested_token_type: tokenType,
        audience: "spellsource-workshop",
        scope: "cards:read cards:write",
    });
    if (
        !result.access_token ||
        result.access_token === subject ||
        result.token_type?.toLowerCase() !== "bearer" ||
        result.issued_token_type !== tokenType
    )
        throw Error("No delegated access");
    return result.access_token;
}

// verify is the host's issuer/signature/expiry verifier. bind creates the
// authenticated GraphQL + ToolCore context for this project and turn only.
export async function openTurn({ config, subject, user, projectId, verify, bind, signal, grant }) {
    signal.throwIfAborted();
    const access = await exchange(config, subject, grant);
    const claims = await verify(access);
    if (
        !user ||
        !projectId ||
        claims.sub !== user ||
        claims.aud !== "spellsource-workshop" ||
        !Number.isFinite(claims.exp) ||
        claims.exp * 1000 <= Date.now()
    )
        throw Error("Invalid delegation");
    const scopes = new Set(String(claims.scope).split(" "));
    const session = bind({ access, projectId, user, signal });
    let base,
        submitted = false;
    return async ({ command, input }) => {
        if (signal.aborted || Date.now() >= claims.exp * 1000) return { error: "Turn expired" };
        if (!input || typeof input !== "object" || Array.isArray(input))
            return { error: "Invalid input" };
        if (!scopes.has("cards:read")) return { error: "Read access required" };
        if (command === "login") return { authorized: true, projectId };
        if (command === "cards list") {
            const { project } = await session.read(commands[command].document, { projectId });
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
