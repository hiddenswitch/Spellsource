# Spellsource GraphQL

This package has the Spellsource Postgraphile server, and it also stores and handles the codegen for the .graphql operations for the website/client/server

## Postgraphile Server

Now decoupled from the website

`yarn develop` or `gradle yarnRunDevelop`

## GraphQL Operations

GraphQL operations are defined in .graphql files within the `graphql` folder

`graphql/web/**` will be generated in typescript for the Website `spellsource-web`

`graphql/client/**` will be generated in C# for the Unity Client `spellsource-client`

`graphql/server/**` will be generated in Java for the backend server `spellsource-server`

`graphql/shared/**` will be generated for all

## GraphQL Code Generation

To generate all typescript, C#, and Java code and live update them:
`gradle generateAll --continuous`

### TypeScript

Generates using [GraphQL Codegen](https://the-guild.dev/graphql/codegen) configured in `codegen.yaml`

`yarn codegen`

### C#

Generates using [Strawberry Shake](https://chillicream.com/docs/strawberryshake) configured in `.graphqlrc.json`

`yarn starwberry-shake`

### Java
Generates using [GraphQL Java Codegen](https://kobylynskyi.github.io/graphql-java-codegen/) configured in `build.gradle`

`gradle graphqlCodegen`

## WebGL and CORS

Run `bash scripts/lint-release` to compare Unity's GraphQL and tracing headers with
`spellsource-graphql/src/browser-cors.json`. Both endpoints use the same list of allowed headers.
Only the listed sites can read credentialed GraphQL responses. The public
trace collector has its own origin policy.

When pinning Unity, stage the submodule first. From the repository root, run
`python3 tools/webgl/check_cors.py --update` and stage `tools/webgl/unity-headers.json`
with the pin. For a separate Unity worktree, add `--unity-root /path/to/unity`.
The script reads `UnityWebRequestGraphQLConnection.cs` and the `UnityTracing.cs`
header delegate. Public CI uses the revision and header names because the Unity
repository is private. The snapshot contains no header values. If transport code
moves or uses a new way to set headers, update the extractor and its tests.

For a new header, review the gateway policy and update the Chromium request
fixture in `tools/webgl/browser-cors.test.cjs`. Deploy the gateway first.
`python3 tools/webgl/check_cors.py --live` checks the deployed preflights before
player promotion. Rollback remains available. With Playwright Chromium installed,
`node --test tools/webgl/browser-cors.test.cjs` also checks that the browser can
read a successful response and a 401 without using an account.
