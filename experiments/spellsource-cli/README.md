# Spellsource CLI experiment

The Workshop agent should use a short program for repetitive card changes. The program reads the project once, computes the changes in the existing isolated workspace and submits one batch against the exact revision it read. The model sees a count, changed keys on request, conflicts or validation issues. Full card JSON stays in the workspace. A single-card edit can still use a direct tool.

This experiment runs locally. It does not install a client, grant a production identity or modify the live Workshop.

## Reproduce

Use Node 26, Python 3 and the repository's installed dependencies. In a standalone copy run `npm install` first.

```sh
node generate.mjs --check
./spellsource --help
./spellsource cards apply --help
node --test pilot.test.mjs
```

The test runs `python3 -I batch.py` and then `python3 -I batch.py --apply` with a private local socket. It executes both documents through GraphQL.js against the reduced schema, with in-memory resolvers and simulated Keycloak endpoints. The fixture changes 36 minions in one mutation, leaves a spell alone and returns a short receipt. No production credentials or data enter the test. The CLI requires a host for login and data commands.

## Generate a small surface

AppMana's CLI uses a reduced schema, selected operation documents, deterministic generation and drift tests. Adopt those conventions. Login is an OIDC operation independent of the GraphQL schema.

The checked-in Spellsource GraphQL snapshot currently lacks the Workshop project fields. This pilot uses a reduced export from the running GraphQL service under its application role. The export contains types only. Supply an absolute path to a trusted SDL export to refresh with `node generate.mjs /path/to/schema.graphql`. Add `--check` to compare without writing files. A normal build only reads the committed subset. The reducer supports the fields and scalar inputs used by these two operations. It is not a general schema exporter.

Each named operation in `operations.graphql` generates a command, variables and document. The host selects a pinned operation by name. The client cannot supply a GraphQL document or project ID. The host must translate the JSON changes into validated patches. GraphQL's JSON scalar cannot describe a CardDesc or enforce the rules for editing it.

Give the agent one short workspace instruction to run `spellsource --help`, then request command help as needed. Redirect results into the program or a file. Expose the existing Python tool and interactive tools that actually require a UI. Remove duplicate bulk tool definitions from the model's active tool list once feature parity is verified. Keep generated schema and large results out of the initial prompt.

## Authentication and transport

- For a desktop user, register a public Keycloak client named `spellsource-cli` for device authorization with S256 PKCE. The pilot tests the device flow helper. A packaged desktop command still needs a trusted issuer configuration and OS credential storage.
- For Workshop, the trusted web host exchanges the current user's access token for a short-lived token with audience `spellsource-workshop` and card scopes. The intended names are proposed configuration. Check signature, issuer, expiration, audience and matching subject before binding it to a project and turn. The pilot injects the signature verifier and project adapter. Check project ownership using the same GraphQL identity and row policies. Reject a failed exchange. Never fall back to a browser token or service account.
- Keep the exchanged token in the trusted host. Inside the sandbox `spellsource login` checks that the turn has an authorized host. There is no browser prompt. The local socket is a stand-in for a private channel, not a socket shared across hosts. The Kubernetes template denies egress and disallows environment injection. Carry framed requests back over the existing host-initiated workspace execution stream, with a runner-local socket per execution. The current bounded Python subprocess wrapper buffers stdout until completion. It needs a separate duplex channel for this to work. Keep ordinary script output separate, enforce request and response size limits and close the channel on cancellation or expiry.
- The current GraphQL token verifier checks issuer and signature. Dedicated audience, scope and project restrictions need enforcement before rollout. A narrower token name alone cannot enforce them. Keep other GraphQL operations inaccessible through this host.

## Production integration

1. Extract preparation from `SpellsourceToolCore.upsertCards` in `spellsource-web/src/server/authoring/core/tool-core.ts`. Share card checks, class ID assignment, art confirmation, patch construction and revision tracking between the CLI and direct tool. Use the original base revision even if the head changes during generation. Pass the prepared patch to the existing commit path. The test adapter implements only replacements for known fixture keys.
2. Attach the project and user from the authenticated turn. Allow one submission per pilot turn. A production implementation needs a durable request ID tied to the user, project, base revision and content, with a stored receipt for lost acknowledgements. A timeout after sending a mutation must lead to checking its result before trying again.
3. Return structured validation failures to the program. A malformed draft can be corrected before dispatch. A conflict requires a fresh read and review. Preserve pending artwork approval as a suspended action with immutable arguments and the original tool call ID. Resume only after an authorized decision and a revision check.
4. Before enabling this in Workshop, test real Keycloak exchange, revoked access, cancellation, cross-project denial, missing scopes, approval after a restart, one revision after a dropped reply and a dry run with no write. Compare the prompt size and revision diff against the direct tool under identical inputs.
