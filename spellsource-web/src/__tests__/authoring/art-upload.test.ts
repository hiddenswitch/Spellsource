import type { NextApiRequest, NextApiResponse } from "next";
import upload from "../../pages/api/authoring/art";
import { putS3Object } from "../../lib/s3-storage";
import { AuthoringGraphQLDataClient } from "../../server/authoring/graphql-data-client";

jest.mock("../../pages/api/auth/[...nextauth]", () => ({
  getSessionDirect: async () => ({ token: { sub: "artist", accessToken: "local-test" } }),
}));
jest.mock("../../lib/s3-storage", () => ({ putS3Object: jest.fn() }));
jest.mock("../../server/authoring/graphql-data-client", () => ({
  AuthoringGraphQLDataClient: jest.fn().mockImplementation(() => ({
    getSharedCardPreview: jest.fn().mockResolvedValue({canEditProject:true,cardKey:"my_sprite"}),
    executeGraphQL: jest.fn(), registerArtAsset: jest.fn(),
  })),
}));

it("does not register a card sprite when the configured web object store rejects the upload", async () => {
  const previousBucket = process.env.S3_ART_BUCKET;
  process.env.S3_ART_BUCKET = "test-art";
  try {
    (putS3Object as jest.Mock).mockRejectedValueOnce(new Error("Storage unavailable"));
    const req = {
      method: "POST",
      body: {
        projectId: "project", cardKey: "my_sprite",
        pngBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
      },
    } as NextApiRequest;
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await upload(req, response as unknown as NextApiResponse);
    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({ error: "Could not save the artwork. Please try again." });
    expect((AuthoringGraphQLDataClient as jest.Mock).mock.results[0].value.executeGraphQL).not.toHaveBeenCalled();
  } finally {
    if (previousBucket === undefined) delete process.env.S3_ART_BUCKET;
    else process.env.S3_ART_BUCKET = previousBucket;
  }
});

it("rejects a non-editor before either store receives the image", async () => {
  (putS3Object as jest.Mock).mockClear();
  const executeGraphQL = jest.fn();
  (AuthoringGraphQLDataClient as jest.Mock).mockImplementationOnce(() => ({
    getSharedCardPreview: async () => ({canEditProject:false}), executeGraphQL,
  }));
  const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await upload({method:"POST",body:{projectId:"other",pngBase64:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII="}} as NextApiRequest, response as unknown as NextApiResponse);
  expect(response.status).toHaveBeenCalledWith(403);
  expect(putS3Object).not.toHaveBeenCalled();
  expect(executeGraphQL).not.toHaveBeenCalled();
});
