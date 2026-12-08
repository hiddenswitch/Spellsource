# Spellsource identity brokers

Spellsource uses the `hiddenswitch` realm for browser sign-in and for linking an additional login to an existing account. Signed-in players can manage links in the Keycloak account console at `/realms/hiddenswitch/account/account-security/linked-accounts`. The federated identity for provider alias `steam` contains the verified numeric SteamID64.

Register these exact callbacks with the platform app owners. The issuer stays on the login hostname when the website moves.

| Provider | Callback on login.spellsource.com | Inputs to configure-brokers.py |
| --- | --- | --- |
| Steam | `/realms/hiddenswitch/broker/steam/endpoint` | Steam OpenID requires no app credential. |
| Google | `/realms/hiddenswitch/broker/google/endpoint` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` for a Web application |
| Discord | `/realms/hiddenswitch/broker/discord/endpoint` | `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` for the registered application |
| Apple | `/realms/hiddenswitch/broker/apple/endpoint` | `APPLE_CLIENT_ID` (Services ID), `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY_FILE` (Sign in with Apple .p8) |

The pinned Steam and Apple extensions run on Keycloak 26.8.1. Google and Discord use Keycloak's built-in Google and OAuth 2.0 providers. To rebuild the GitOps provider directory, run `./spellsource-keycloak/build-brokers.sh <gitops>/brokers` with Maven and JDK 21 or newer. The kustomization generates a content-addressed ConfigMap that the Keycloak pod copies into its providers directory.

Use an authenticated Keycloak admin CLI session to create or update registered providers. Supply credential values through the process environment or a mounted key file. Configure each ready alias independently.

```sh
./spellsource-keycloak/configure-brokers.py --config /path/to/kcadm.config google discord apple
```

The Unity client uses the public `spellsource-device` client and the OAuth device authorization grant. The player opens the system browser, verifies a short code, and chooses a provider. To provision the client in a new environment, include `--native-client` with the exact WebGL origins.

```sh
./spellsource-keycloak/configure-brokers.py --native-client \
  --web-origin https://spellsource.com --web-origin https://www.spellsource.com --web-origin https://playspellsource.com steam
```

The website uses a separate confidential client, `spellsource-web`, with PKCE S256, exact `/api/auth/callback/keycloak` redirect URIs, and a Kubernetes Secret named `spellsource-web-oidc` with key `client-secret`. The built-in `account-console` is a public PKCE client with a redirect restricted to its own console.
