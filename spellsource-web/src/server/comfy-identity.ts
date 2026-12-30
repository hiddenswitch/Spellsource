import { getServerConfig } from "./config";
import { exchangeKeycloakAccessToken } from "./keycloak-token-exchange";

export async function comfyHeaders(token?: string): Promise<Record<string, string>> {
  const { authMode: mode } = getServerConfig().comfy;
  if (mode === "forward") return token ? { Authorization: `Bearer ${token}` } : {};
  if (mode !== "exchange" || !token) {
    throw new Error("A signed image service session is required.");
  }
  const credential = await exchangeKeycloakAccessToken(token, "comfyui", {
    serviceLabel: "image service",
  });
  return { Authorization: credential.authorization };
}
