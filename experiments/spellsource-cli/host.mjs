// Trusted side only. Never copy this process or its configuration into the pod.
import * as oidc from "openid-client";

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
