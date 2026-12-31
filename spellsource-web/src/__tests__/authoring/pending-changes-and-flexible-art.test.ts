import { createHash } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { handEntity } from "../../lib/card-face/hand-entity";
import { assignCardArt } from "../../lib/assigned-card-art";
import type { AuthoringCardEntry } from "../../lib/authoring-types";

const mockRequireContext = jest.fn();
const mockListBespritedVersions = jest.fn();
const mockReadBespritedBytes = jest.fn();
const mockStoreArt = jest.fn();
const mockStoreAse = jest.fn();
const mockPrivateArtBytes = jest.fn();
const mockGeneratedArtBytes = jest.fn();
const mockResolveProjectArt = jest.fn();

jest.mock("../../server/authoring/request-auth", () => ({
  queryText: (req: NextApiRequest, key: string) => {
    const v = req.query?.[key];
    return typeof v === "string" ? v : "";
  },
  requireAuthoringGqlContext: (...args: unknown[]) => mockRequireContext(...args),
}));

jest.mock("../../server/authoring/besprited-diff-webp", () => ({
  humanizeArtifactTitle: (k: string) => k,
  listBespritedArtifactVersions: (...args: unknown[]) => mockListBespritedVersions(...args),
  readBespritedArtifactVersionBytes: (...args: unknown[]) => mockReadBespritedBytes(...args),
}));

jest.mock("../../lib/s3-storage", () => ({
  storeContentAddressedArt: (...args: unknown[]) => mockStoreArt(...args),
  storeContentAddressedAseprite: (...args: unknown[]) => mockStoreAse(...args),
}));

jest.mock("../../server/authoring/art-proposals", () => ({
  privateArtBytes: (...args: unknown[]) => mockPrivateArtBytes(...args),
}));

jest.mock("../../server/authoring/project-art", () => ({
  generatedArtBytes: (...args: unknown[]) => mockGeneratedArtBytes(...args),
  resolveProjectArt: (...args: unknown[]) => mockResolveProjectArt(...args),
}));

import pendingChangesHandler from "../../pages/api/authoring/pending-changes";

function makeRes() {
  const res: Record<string, unknown> = { statusCode: 200, body: undefined };
  res.status = jest.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json = jest.fn((payload: unknown) => {
    res.body = payload;
    return res;
  });
  return res as unknown as NextApiResponse & { statusCode: number; body: Record<string, unknown> };
}

describe("pending-changes publish_all & flexible card art", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockListBespritedVersions.mockResolvedValue([]);
    mockPrivateArtBytes.mockResolvedValue(undefined);
    mockGeneratedArtBytes.mockResolvedValue("");
    mockResolveProjectArt.mockResolvedValue(new Map());
  });

  test("omits already-published cards matching latest revision and ignores stale older Besprited saves", async () => {
    const aseBase64 = Buffer.from("fake-aseprite-bytes").toString("base64");
    const aseSha = createHash("sha256").update(Buffer.from(aseBase64, "base64")).digest("hex");
    const cardDesc = {
      id: "minion_alley_lookout",
      name: "Alley Lookout",
      type: "MINION",
      baseManaCost: 2,
      baseAttack: 2,
      baseHp: 3,
      art: {
        sprite: { named: `/art/${"a".repeat(64)}.png` },
      },
    };
    const project = {
      id: "proj-1",
      ownerSub: "user-1",
      headRevisionId: "rev-2",
      headRevision: {
        id: "rev-2",
        createdAt: "2026-12-22T02:10:00Z",
        cardsMap: {
          minion_alley_lookout: {
            cardKey: "minion_alley_lookout",
            artHash: "a".repeat(64),
            asepriteBase64: aseBase64,
            cardDesc,
          },
        },
      },
    };
    mockListBespritedVersions.mockResolvedValue([
      {
        versionId: "v-old",
        sha256: aseSha,
        frameCount: 1,
        createdAt: "2026-12-22T01:00:00Z",
        thumbnailUrl: "/thumb.png",
        asepriteUploadName: "old.aseprite",
      },
    ]);
    const gqlClient = {
      getProject: jest.fn().mockResolvedValue(project),
      listSavedContent: jest.fn().mockResolvedValue({
        projects: [project],
        editableCards: [],
        publishedCards: [
          {
            cardId: "user-1_proj-1_minion_alley_lookout",
            editableCardId: "minion_alley_lookout",
            ownerSub: "user-1",
            published: true,
            cardDesc: { ...cardDesc, id: "user-1_proj-1_minion_alley_lookout" },
            updatedAt: "2026-12-22T02:11:00Z",
          },
        ],
        decks: [],
      }),
      listChatThreads: jest.fn().mockResolvedValue([]),
      getThreadMessages: jest.fn().mockResolvedValue([]),
    };
    mockRequireContext.mockResolvedValue({
      auth: { userSub: "user-1", accessToken: "tok" },
      gqlClient,
    });

    const req = {
      method: "GET",
      query: { projectId: "proj-1" },
    } as unknown as NextApiRequest;
    const res = makeRes();

    await pendingChangesHandler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.items).toEqual([]);
  });

  test("publish_all publishes latest head revision without pinning a stale revisionId", async () => {
    const cardDesc = {
      id: "spell_spark",
      name: "Spark",
      type: "SPELL",
      baseManaCost: 1,
      description: "Deal 2 damage.",
      art: {
        cardSprite: { named: `/art/${"b".repeat(64)}.png` },
        particleHierarchyJson: "{\"root\":{}}",
      },
    };
    const project = {
      id: "proj-2",
      ownerSub: "user-1",
      headRevisionId: "rev-9",
      headRevision: {
        id: "rev-9",
        createdAt: "2026-12-22T02:20:00Z",
        cardsMap: {
          spell_spark: {
            cardKey: "spell_spark",
            cardDesc,
          },
        },
      },
    };
    let published = false;
    const gqlClient = {
      getProject: jest.fn().mockResolvedValue(project),
      listSavedContent: jest.fn().mockImplementation(async () => ({
        projects: [project],
        editableCards: [],
        publishedCards: published
          ? [
              {
                cardId: "user-1_proj-2_spell_spark",
                editableCardId: "spell_spark",
                ownerSub: "user-1",
                published: true,
                cardDesc: { ...cardDesc, id: "user-1_proj-2_spell_spark" },
                updatedAt: "2026-12-22T02:21:00Z",
              },
            ]
          : [],
        decks: [],
      })),
      listChatThreads: jest.fn().mockResolvedValue([]),
      getThreadMessages: jest.fn().mockResolvedValue([]),
      publishProjectCards: jest.fn().mockImplementation(async (args) => {
        published = true;
        expect(args.revisionId).toBeUndefined();
        return {
          publishedCards: [{ cardId: "user-1_proj-2_spell_spark", editableCardId: "spell_spark" }],
          errors: {},
        };
      }),
    };
    mockRequireContext.mockResolvedValue({
      auth: { userSub: "user-1", accessToken: "tok" },
      gqlClient,
    });

    const req = {
      method: "POST",
      body: { projectId: "proj-2", action: "publish_all" },
    } as unknown as NextApiRequest;
    const res = makeRes();

    await pendingChangesHandler(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.publishedCardKeys).toEqual(["spell_spark"]);
    expect(res.body.items).toEqual([]);
  });

  test("publishing an actor-only proposal respects the reviewed JSON, revision, and concurrent effect edits", async () => {
    const cardKey = "minion_guard";
    const art = {sprite: {named: "Guard"}, particleHierarchyJson: '{"actorEvents":{"hit":{"tag":"Flinch"}}}'};
    const next = '{"actorEvents":{"hit":{"tag":"Flinch"},"summon":{"tag":"Rise"}}}';
    const cardDesc = {id:cardKey, type:"MINION", name:"Guard", art};
    const project = {id:"p", ownerSub:"user-1", headRevisionId:"r1",
      headRevision:{id:"r1", cardsMap:{[cardKey]:{cardKey,cardDesc}}}};
    const source = "particle effect " + createHash("sha256").update(next).digest("hex").slice(0,12);
    const output = {cardKey, kind:"data-effectProposal", baseRevisionId:"r1",
      change:{operation:"assign",assignments:[{cardKey,source}]},
      cardDesc:{...cardDesc,art:{...art,particleHierarchyJson:next}}};
    const gqlClient = {
      getProject:jest.fn().mockResolvedValue(project),
      listSavedContent:jest.fn().mockResolvedValue({publishedCards:[]}),
      listChatThreads:jest.fn().mockResolvedValue([]),
      getChatThread:jest.fn().mockResolvedValue(null),
      getThreadMessages:jest.fn().mockResolvedValue([{id:"m",role:"assistant",
        partsJson:[{type:"tool-result", toolName:"build_spell_vfx", toolCallId:"apply",output}]}]),
      commitProjectPatch:jest.fn(),
    };
    mockRequireContext.mockResolvedValue({auth:{userSub:"user-1",accessToken:"tok"},gqlClient});
    const query = {projectId:"p",threadId:"t"};
    const get = async () => {
      const res = makeRes();
      await pendingChangesHandler({method:"GET",query} as unknown as NextApiRequest,res);
      expect(res.statusCode).toBe(200);
      return (res.body.items as Array<{category:string}>).filter(i => i.category === "effect");
    };
    expect(await get()).toMatchObject([{effectHierarchyJson:next}]);
    output.baseRevisionId = "older";
    expect(await get()).toHaveLength(0);
    output.baseRevisionId = "r1";
    const newer = JSON.parse(JSON.stringify(project)) as typeof project;
    newer.headRevision.cardsMap[cardKey].cardDesc.art.particleHierarchyJson = '{"actorEvents":{"hit":{"tag":"Blink"}}}';
    gqlClient.getProject.mockResolvedValueOnce(project).mockResolvedValueOnce(newer);
    const res = makeRes();
    const publish = {method:"POST",body:{...query,action:"publish_one",itemId:"effect:"+cardKey}};
    await pendingChangesHandler(publish as unknown as NextApiRequest,res);
    expect(res.statusCode).toBe(409);
    expect(gqlClient.commitProjectPatch).not.toHaveBeenCalled();
  });

  test("handEntity and assignCardArt preserve distinct cardSprite, battlefieldSprite, flip overrides, and cardLayoutJson", () => {
    const hashCard = "c".repeat(64);
    const hashBoard = "d".repeat(64);
    const baseEntry: AuthoringCardEntry = {
      cardKey: "spell_duel_flare",
      cardDesc: {
        id: "spell_duel_flare",
        name: "Duel Flare",
        type: "SPELL",
        baseManaCost: 2,
        description: "Deal 3 damage.",
        art: {
          cardLayoutJson: JSON.stringify({
            cardSize: { width: 160, height: 220 },
            hide: ["title", "description"],
            elements: { iconTray: { visible: false } },
          }),
          particleHierarchyJson: "{\"root\":{}}",
        },
      },
    };
    const withCardArt = assignCardArt(baseEntry, hashCard, "cardSprite");
    const withBoth = assignCardArt(withCardArt, hashBoard, "battlefieldSprite", {
      flipX: true,
      flipY: false,
      overrideFlip: true,
    });

    const entity = handEntity(withBoth.cardDesc);
    expect(entity.art.cardSprite).toEqual({ named: `/art/${hashCard}.png` });
    expect(entity.art.battlefieldSprite).toEqual({
      named: `/art/${hashBoard}.png`,
      flipX: true,
      flipY: false,
      overrideFlip: true,
    });
    expect(entity.art.cardLayoutJson).toContain("\"width\":160");
    expect(entity.art.particleHierarchyJson).toBe("{\"root\":{}}");
  });
});
