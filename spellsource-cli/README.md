# Spellsource CLI

The Workshop agent should use a short program for repetitive card changes. The program reads the project once, computes the changes in the existing isolated workspace and submits one batch against the exact revision it read. The model sees a count, changed keys on request, conflicts or validation issues. Full card JSON stays in the workspace. A single-card edit can still use a direct tool.

The module runs locally. Production identity and Workshop integration are still pending.

## Build and test

From the repository root with Node 26 and Python 3 installed, run

```sh
./gradlew :spellsource-cli:build
./spellsource-cli/build/runner/bin/spellsource --help
./spellsource-cli/build/runner/bin/spellsource cards apply --help
```

Gradle checks the committed manifest for drift, runs the CLI tests and stages the runner and sidecar separately. Only the runner directory belongs in the coding workspace. The trusted web application owns `host.mjs`. Run `./gradlew :spellsource-cli:generate` after editing the pinned operations or schema.

### Optional Python generation

Run `./gradlew :spellsource-cli:generatePython` with `uvx` installed on the build machine. [Turms](https://pypi.org/project/turms/) generates a Pydantic 2 model layer and the `SpellsourceClient` mixin in `spellsource-cli/build/python/spellsource/schema.py`. The generator keeps available field descriptions and fills in missing Workshop descriptions. Some arguments have no upstream documentation. UUIDs are typed, while card bodies remain JSON values because the API declares them as JSON scalars.

The generated methods need a transport implementation. Do not give workspace Python a token or map raw mutations directly to the sidecar. The sidecar accepts validated card changes and derives project identity from its grant. The raw GraphQL mutation takes prepared patches. The example uses the working CLI socket protocol through the Python standard library. It needs no Python dependencies in the workspace.

The test runs `python3 -I examples/batch.py` and then `python3 -I examples/batch.py --apply` with a private local socket. It executes both documents through GraphQL.js against the reduced schema, with in-memory resolvers and simulated Keycloak endpoints. The fixture changes 36 minions in one mutation, leaves a spell alone and returns a short receipt. No production credentials or data enter the test. The CLI requires the sidecar socket for login and data commands.

## Generate a small surface

AppMana's CLI uses a reduced schema, selected operation documents, deterministic generation and drift tests. Login is an OIDC operation independent of the GraphQL schema.

The checked-in Spellsource GraphQL snapshot currently lacks the Workshop project fields. This module uses a reduced export from the running GraphQL service under its application role. The export contains types only. From the module directory, supply an absolute path to a trusted SDL export to refresh with `node generate.mjs /path/to/schema.graphql`. Add `--check` to compare without writing files. A normal build only reads the committed subset. The reducer supports the fields and scalar inputs used by these two operations. It is not a general schema exporter.

Each named operation in `operations.graphql` generates a command, variables and document. The sidecar selects a pinned operation by name. The client cannot supply a GraphQL document or project ID. The trusted Workshop adapter must translate the JSON changes into validated patches. GraphQL's JSON scalar cannot describe a CardDesc or enforce the rules for editing it.

Give the agent one short workspace instruction to run `spellsource --help`, then request command help as needed. Redirect results into the program or a file. Expose the existing Python tool and interactive tools that actually require a UI. Remove duplicate bulk tool definitions from the model's active tool list once feature parity is verified. Keep generated schema and large results out of the initial prompt.

## Authentication and transport

- For a desktop user, register a public Keycloak client named `spellsource-cli` for device authorization with S256 PKCE. The test suite covers the device flow helper. A packaged desktop command still needs a trusted issuer configuration and OS credential storage.
- For Workshop, the trusted web host exchanges the current user's access token for a short-lived token with audience `spellsource-workshop` and card scopes. The intended names are proposed configuration. Check signature, issuer, expiration, audience and matching subject before binding it to a project and turn. The pilot injects the signature verifier and project adapter. Check project ownership using the same GraphQL identity and row policies. Reject a failed exchange. Never fall back to a browser token or service account.
### Sidecar boundary

The web host performs the exchange. Deliver only the short-lived delegated token, subject, project and expiry to the sidecar over a separate authenticated control channel. The sandbox runner must never see the browser session, client secret, delegated bearer or refresh token. The prototype injects provisioning directly in tests. The deployment needs a trusted provisioning path such as a bounded, host-initiated exec stream into the named sidecar container. Keep the credential in memory, out of arguments, environment, files, tracing and stdout. The workspace must have no access to this control channel.

Mount a memory-backed socket directory writable in the sidecar and read-only in the runner. Use a different non-root UID for the sidecar, a dedicated socket group, separate PID namespaces and no service account token. Use a single active execution per socket and revoke the grant on termination. A workspace can outlive a conversation turn. Never reuse a previous turn's connection or credentials. The runner image needs only Node, the CLI and its command manifest. The runner can use the fixed path `/run/spellsource/turn.sock`. The test overrides this path for isolation.

`sidecar.mjs` exposes bounded, one-request Unix socket RPC. It checks the command, fields, expiry, scopes and the base revision. It accepts no caller-supplied GraphQL document or identity. The trusted transport uses a fixed HTTPS destination, disallows redirects and attaches the delegated bearer only to registered documents. The sidecar is the only container that holds credentials. Upstream failures yield a short error and do not automatically retry a write.

### Cluster rollout requirements

The live workspace SandboxTemplate has managed empty egress. A second Calico policy in `spellsource-users` denies all egress at order 500. The current GraphQL service selects `app.kubernetes.io/name=spellsource-graphql` in `spellsource` and targets TCP 5678 over HTTP. Before rollout provide an authenticated TLS listener for that service. Narrow both managed and Calico policies to the workspace template and the same selected service pods and TLS port. Keep the file sandbox and other tenant pods isolated. Supply the trusted service address via deployment configuration or limit DNS resolution to cluster DNS. Never allow general internet access for login.

Network policies apply to the entire pod. The runner can reach the same listener. Require a sidecar-only client identity at the listener, for example a client certificate mounted only in the sidecar, and enforce delegated audience, scopes, project ownership, operation allowlist and expiry at the service. The existing GraphQL verifier checks issuer and signature. It does not yet enforce this proposed sandbox policy. Verify these controls with a live negative test from the runner before changing GitOps. The test suite currently uses an injected GraphQL transport with a simulated authentication check.

## Production integration

1. Extract preparation from `SpellsourceToolCore.upsertCards` in `spellsource-web/src/server/authoring/core/tool-core.ts`. Share card checks, class ID assignment, art confirmation, patch construction and revision tracking between the CLI and direct tool. Use the original base revision even if the head changes during generation. Pass the prepared patch to the existing commit path. The test adapter implements only replacements for known fixture keys.
2. Attach the project and user from the authenticated turn. Allow one submission per turn. A production implementation needs a durable request ID tied to the user, project, base revision and content, with a stored receipt for lost acknowledgements. A timeout after sending a mutation must lead to checking its result before trying again.
3. Return structured validation failures to the program. A malformed draft can be corrected before dispatch. A conflict requires a fresh read and review. Preserve pending artwork approval as a suspended action with immutable arguments and the original tool call ID. Resume only after an authorized decision and a revision check.
4. Before enabling this in Workshop, test real Keycloak exchange, revoked access, cancellation, cross-project denial, missing scopes, approval after a restart, one revision after a dropped reply and a dry run with no write. Compare the prompt size and revision diff against the direct tool under identical inputs.

### Live transport check

With workspace dependencies installed, run the following from the repository root to create a disposable guest and a temporary Workshop project on spellsource.com.

```sh
SPELLSOURCE_LIVE_GUEST=1 node_modules/.bin/tsx spellsource-cli/test/guest.live.mts
```

The test starts the CLI with only its socket path in the environment. A trusted fixture accepts one fixed 36-card batch, uses the website's card normalization and patch helpers, and submits the generated GraphQL operation. It reads every entry back and archives the project in a cleanup block. This verifies the CLI transport and patch format. It does not test the Keycloak exchange or grant a sandbox access to any existing project.
