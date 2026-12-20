import {createHash} from "node:crypto";
import {getServerConfig} from "./config";

type Credential = {authorization:string; expires:number};
const credentials = new Map<string,Promise<Credential>>();
const limit = 256;

async function exchange(subject:string): Promise<Credential> {
  const { auth } = getServerConfig();
  const started = Date.now();
  const response = await fetch(auth.issuer+"/protocol/openid-connect/token", {
    method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000),
    body:new URLSearchParams({
      grant_type:"urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token_type:"urn:ietf:params:oauth:token-type:access_token",
      requested_token_type:"urn:ietf:params:oauth:token-type:access_token",
      audience:"comfyui",subject_token:subject,client_id:auth.clientId,client_secret:auth.clientSecret,
    }),
  });
  if (!response.ok) throw new Error("The image service could not authorize this session. Sign in again.");
  const {access_token,expires_in,token_type} = await response.json();
  if (typeof access_token!=="string" || !access_token || !/^bearer$/i.test(token_type) ||
      !Number.isFinite(expires_in) || expires_in<=0)
    throw new Error("Invalid image service credential.");
  return {authorization:"Bearer "+access_token,expires:started+Math.min(expires_in,300)*1000};
}

// Keep credentials in memory only. A renewed browser session has a different
// subject token and must never reuse a previous session's exchange.
export async function comfyHeaders(token?:string): Promise<Record<string,string>> {
  const { authMode: mode } = getServerConfig().comfy;
  if (mode==="forward") return token ? {Authorization:"Bearer "+token} : {};
  if (mode!=="exchange" || !token) throw new Error("A signed image service session is required.");
  const key = createHash("sha256").update(token).digest("hex");
  let current = credentials.get(key);
  if (current && (await current).expires <= Date.now()+10000) {
    if (credentials.get(key)===current) credentials.delete(key);
    current = credentials.get(key);
  }
  if (!current) {
    if (credentials.size>=limit) credentials.delete(credentials.keys().next().value!);
    current = exchange(token);
    credentials.set(key,current);
    current.catch(()=>{if (credentials.get(key)===current) credentials.delete(key);});
  }
  const credential = await current;
  if (credential.expires <= Date.now()) throw new Error("Image service credential expired.");
  return {Authorization:credential.authorization};
}
