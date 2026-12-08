import sharp from "sharp";
import { getS3Object } from "./s3-storage";
import { prepareReference } from "./art-reference";

jest.mock("./s3-storage", () => ({ getS3Object: jest.fn() }));

test.each([
  ["prop", [255, 0, 255]],
  ["style", [137, 133, 137]],
] as const)("the %s reference preserves 1x sprite texels and mattes transparent pixels", async (role, matte) => {
  const body = await sharp(Buffer.from([10, 20, 30, 255, 2, 4, 6, 0]), {raw:{width:2,height:1,channels:4}}).png().toBuffer();
  (getS3Object as jest.MockedFunction<typeof getS3Object>).mockResolvedValue({body, contentType:"image/png"});
  const ref = await prepareReference("a".repeat(64), role);
  const {data, info} = await sharp(Buffer.from(ref.url.split(",")[1], "base64")).raw().toBuffer({resolveWithObject:true});
  expect(info).toMatchObject({width:16,height:8,channels:3});
  const row = Buffer.from([...Array(8).fill([10,20,30]), ...Array(8).fill(matte)].flat());
  for (let y=0;y<8;y++) expect(data.subarray(y*48,(y+1)*48)).toEqual(row);
});

test("a reference must identify an existing art hash", async () => {
  jest.clearAllMocks();
  await expect(prepareReference("https://example.org/sprite.png", "style")).rejects.toThrow("Invalid art reference hash");
  expect(getS3Object).not.toHaveBeenCalled();
});
