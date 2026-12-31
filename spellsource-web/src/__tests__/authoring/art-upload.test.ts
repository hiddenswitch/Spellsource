/** @jest-environment node */
import { graphql } from "graphql";
import { putS3Object } from "../../lib/s3-storage";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";
import { createAuthoringAgentGraphQLSchema } from "../../server/authoring/graphql-subgraph";

jest.mock("../../lib/s3-storage", () => ({ putS3Object: jest.fn() }));
jest.mock("../../server/authoring/graphql-data-client", () => ({
  AuthoringGraphQLDataClient: jest.fn().mockImplementation(() => ({
    getSharedCardPreview: jest.fn().mockResolvedValue({ canEditProject: true, cardKey: "my_sprite" }),
    executeGraphQL: jest.fn(),
    registerArtAsset: jest.fn(),
  })),
}));

const UPLOAD_MUTATION = `
  mutation UploadAuthoringArt($projectId: ID!, $cardKey: String, $pngBase64: String!, $prompt: String) {
    uploadAuthoringArt(projectId: $projectId, cardKey: $cardKey, pngBase64: $pngBase64, prompt: $prompt) {
      sha256
      artUrl
    }
  }
`;

const ONE_BY_ONE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=";

it("does not register a card sprite when the configured web object store rejects the upload", async () => {
  const previousBucket = process.env.S3_ART_BUCKET;
  process.env.S3_ART_BUCKET = "test-art";
  try {
    (putS3Object as jest.Mock).mockRejectedValueOnce(new Error("Storage unavailable"));
    const schema = createAuthoringAgentGraphQLSchema();
    const result = await graphql({
      schema,
      source: UPLOAD_MUTATION,
      variableValues: {
        projectId: "project",
        cardKey: "my_sprite",
        pngBase64: ONE_BY_ONE_PNG,
      },
      contextValue: {
        auth: { userSub: "artist", accessToken: "local-test", isGuest: false },
      },
    });
    expect(result.errors?.[0]?.message).toBe("Could not save the artwork. Please try again.");
    expect(
      (AuthoringGraphQLDataClient as jest.Mock).mock.results[0].value.executeGraphQL
    ).not.toHaveBeenCalled();
  } finally {
    if (previousBucket === undefined) delete process.env.S3_ART_BUCKET;
    else process.env.S3_ART_BUCKET = previousBucket;
  }
});

it("rejects a non-editor before either store receives the image", async () => {
  (putS3Object as jest.Mock).mockClear();
  const executeGraphQL = jest.fn();
  (AuthoringGraphQLDataClient as jest.Mock).mockImplementationOnce(() => ({
    getSharedCardPreview: async () => ({ canEditProject: false }),
    executeGraphQL,
  }));
  const schema = createAuthoringAgentGraphQLSchema();
  const result = await graphql({
    schema,
    source: UPLOAD_MUTATION,
    variableValues: {
      projectId: "other",
      pngBase64: ONE_BY_ONE_PNG,
    },
    contextValue: {
      auth: { userSub: "artist", accessToken: "local-test", isGuest: false },
    },
  });
  expect(result.errors?.[0]?.message).toMatch(/FORBIDDEN/i);
  expect(putS3Object).not.toHaveBeenCalled();
  expect(executeGraphQL).not.toHaveBeenCalled();
});
