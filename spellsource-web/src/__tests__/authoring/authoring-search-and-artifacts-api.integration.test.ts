/** @jest-environment node */
import { graphql } from "graphql";
import { decodeIndex, searchOperation } from "../../lib/workshop-search";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";

const execGqlSpy = jest.spyOn(AuthoringGraphQLDataClient.prototype, "executeGraphQL");

const ARTIFACTS_QUERY = `
  query AuthoringArtifacts($tab: String, $kinds: [String!], $after: String) {
    authoringArtifacts(tab: $tab, kinds: $kinds, after: $after) {
      items {
        id
        kind
        title
        projectId
        threadId
        messageId
        toolCallId
        thumbnail
        cardKey
        filePath
      }
      after
    }
  }
`;

const AUTH_CTX = {
  auth: { userSub: "user-1", accessToken: "tok", isGuest: false },
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe("workshopSearch GraphQL integration", () => {
  test("rejects unauthenticated requests and oversized cursor", async () => {
    const schema = createAuthoringAgentGraphQLSchema();
    const unauth = await graphql({
      schema,
      source: searchOperation,
      variableValues: { after: null },
      contextValue: { auth: null },
    });
    expect(unauth.errors?.[0]?.message).toMatch(/UNAUTHENTICATED/i);

    const oversized = await graphql({
      schema,
      source: searchOperation,
      variableValues: { after: "x".repeat(2049) },
      contextValue: AUTH_CTX,
    });
    expect(oversized.errors?.[0]?.message).toMatch(/Invalid search cursor/i);
  });

  test("returns owner-scoped compressed search index and pagination cursor", async () => {
    execGqlSpy.mockResolvedValueOnce({
      allAuthoringChatMessages: {
        nodes: [
          {
            id: "m1",
            role: "assistant",
            authorSub: "user-1",
            projectId: "proj-1",
            threadId: "t-1",
            partsJson: JSON.stringify([{ type: "text", text: "Created Ember Fox card" }]),
          },
          {
            id: "m2",
            role: "assistant",
            authorSub: "other-user",
            projectId: "proj-2",
            threadId: "t-2",
            partsJson: JSON.stringify([{ type: "text", text: "Secret other user text" }]),
          },
        ],
        pageInfo: { hasNextPage: true, endCursor: "cursor-2" },
      },
    });

    const schema = createAuthoringAgentGraphQLSchema();
    const out = await graphql({
      schema,
      source: searchOperation,
      variableValues: { after: null },
      contextValue: AUTH_CTX,
    });
    expect(out.errors).toBeUndefined();
    const page = (out.data as { workshopSearch: { gzipBase64: string; after: string | null } })
      .workshopSearch;
    expect(page.after).toBe("cursor-2");
    const decoded = decodeIndex(Buffer.from(page.gzipBase64, "base64"));
    expect(JSON.stringify(decoded)).not.toContain("Secret other user text");
  });

  test("surfaces sanitized error when upstream GraphQL fails", async () => {
    execGqlSpy.mockRejectedValueOnce(new Error("DB timeout"));
    const schema = createAuthoringAgentGraphQLSchema();
    const out = await graphql({
      schema,
      source: searchOperation,
      variableValues: {},
      contextValue: AUTH_CTX,
    });
    expect(out.errors?.[0]?.message).toBe("Search is temporarily unavailable.");
  });
});

describe("authoringArtifacts GraphQL integration", () => {
  test("validates tab, artifact kind, and cursor length", async () => {
    const schema = createAuthoringAgentGraphQLSchema();

    const r1 = await graphql({
      schema,
      source: ARTIFACTS_QUERY,
      variableValues: { tab: "invalid" },
      contextValue: AUTH_CTX,
    });
    expect(r1.errors?.[0]?.message).toMatch(/Invalid artifact/i);

    const r2 = await graphql({
      schema,
      source: ARTIFACTS_QUERY,
      variableValues: { tab: "artifacts", kinds: ["not_a_real_kind"] },
      contextValue: AUTH_CTX,
    });
    expect(r2.errors?.[0]?.message).toMatch(/Invalid artifact|Unknown artifact type/i);

    const r3 = await graphql({
      schema,
      source: ARTIFACTS_QUERY,
      variableValues: { tab: "uploads", kinds: ["Card"] },
      contextValue: AUTH_CTX,
    });
    expect(r3.errors?.[0]?.message).toMatch(/Invalid artifact|Uploads do not filter|Unknown artifact type/i);
  });

  test("fetches assistant artifacts and handles upstream errors cleanly", async () => {
    const schema = createAuthoringAgentGraphQLSchema();

    execGqlSpy.mockResolvedValueOnce({
      allAuthoringChatMessages: {
        nodes: [],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    });
    const r1 = await graphql({
      schema,
      source: ARTIFACTS_QUERY,
      variableValues: { tab: "artifacts" },
      contextValue: AUTH_CTX,
    });
    expect(r1.errors).toBeUndefined();
    expect(r1.data?.authoringArtifacts).toEqual({ items: [], after: null });

    execGqlSpy.mockRejectedValueOnce(new Error("upstream down"));
    const r2 = await graphql({
      schema,
      source: ARTIFACTS_QUERY,
      variableValues: { tab: "uploads" },
      contextValue: AUTH_CTX,
    });
    expect(r2.errors?.[0]?.message).toBe("Could not load artifacts.");
  });

  test("lists and previews particle Effect artifacts with WebP thumbnails and matches meteor in searchWorkshopArtifacts", async () => {
    const { searchWorkshopArtifacts } = await import("../../server/authoring/workshop-artifact-tools");
    const webpThumb = "/art/" + "d".repeat(64) + ".webp";
    const messageRow = {
      id: "11111111-1111-4111-8111-111111111111",
      authorSub: "user-1",
      role: "assistant",
      projectId: "proj-1",
      threadId: "thread-1",
      partsJson: [
        {
          type: "tool-result",
          toolCallId: "tc-vfx-1",
          toolName: "build_spell_vfx",
          output: {
            kind: "data-vfxPreview",
            cardKey: "spell_meteor_strike",
            effectCategory: "IMPACT",
            hierarchyPath: "/workspace/artifacts/vfx/meteor-strike/effect.json",
            particleHierarchySpec: {
              version: 1,
              effectCategory: "IMPACT",
              description: "Falling meteor ember strike",
              root: {
                name: "MeteorRoot",
                children: [{ name: "CraterSparks", role: "burst", anchor: "target" }],
              },
            },
            vfxPreview: { animatedUrl: webpThumb },
          },
        },
      ],
    };

    const schema = createAuthoringAgentGraphQLSchema();
    execGqlSpy.mockResolvedValueOnce({
      allAuthoringChatMessages: {
        nodes: [messageRow],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    });
    const listRes = await graphql({
      schema,
      source: ARTIFACTS_QUERY,
      variableValues: { tab: "artifacts", kinds: ["Effect"] },
      contextValue: AUTH_CTX,
    });
    expect(listRes.errors).toBeUndefined();
    const items = (listRes.data as { authoringArtifacts: { items: Array<Record<string, unknown>> } })
      .authoringArtifacts.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "Effect",
      title: "Meteor Strike",
      cardKey: "spell_meteor_strike",
      filePath: "/workspace/artifacts/vfx/meteor-strike/effect.json",
      thumbnail: webpThumb,
    });

    execGqlSpy.mockResolvedValueOnce({
      allAuthoringChatMessages: { nodes: [messageRow] },
    });
    execGqlSpy.mockResolvedValueOnce({
      authoringProjectById: null,
    });
    const previewRes = await graphql({
      schema,
      source: `
        query Preview($projectId: ID, $messageId: ID!, $toolCallId: String!, $artifactId: String!) {
          authoringArtifactPreview(
            projectId: $projectId
            messageId: $messageId
            toolCallId: $toolCallId
            artifactId: $artifactId
          ) {
            json
          }
        }
      `,
      variableValues: {
        projectId: "proj-1",
        messageId: messageRow.id,
        toolCallId: "tc-vfx-1",
        artifactId: String(items[0].id),
      },
      contextValue: AUTH_CTX,
    });
    expect(previewRes.errors).toBeUndefined();
    const detail = JSON.parse(
      (previewRes.data as { authoringArtifactPreview: { json: string } }).authoringArtifactPreview.json
    );
    expect(detail).toMatchObject({
      effectCategory: "IMPACT",
      description: "Falling meteor ember strike",
      cardKey: "spell_meteor_strike",
      hierarchyPath: "/workspace/artifacts/vfx/meteor-strike/effect.json",
      rootName: "MeteorRoot",
    });

    const mockClient = {
      executeGraphQL: jest.fn().mockResolvedValue({
        allAuthoringChatMessages: {
          edges: [{ cursor: "c1", node: messageRow }],
          pageInfo: { hasNextPage: false },
        },
      }),
    };
    const searchRes = await searchWorkshopArtifacts(mockClient, "user-1", "proj-1", {
      query: "meteor",
      kind: "Effect",
    });
    expect(searchRes.items).toHaveLength(1);
    expect(searchRes.items[0]).toMatchObject({
      kind: "Effect",
      title: "Meteor Strike",
      cardKey: "spell_meteor_strike",
      filePath: "/workspace/artifacts/vfx/meteor-strike/effect.json",
    });
  });
});
