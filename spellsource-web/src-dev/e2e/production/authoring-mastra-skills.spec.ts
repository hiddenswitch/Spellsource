import { expect } from "@playwright/test";
import type { TypedDocumentNode } from "@graphql-typed-document-node/core";
import { print } from "graphql";
import { createClient } from "graphql-ws";
import {
  AuthoringAgentStatusDocument,
  AuthoringChatStreamDocument,
  type AuthoringChatStreamSubscription,
  CreateAuthoringProjectDocument,
  SendAuthoringChatMessageDocument,
} from "../../../src/__generated__/client";
import { siteURL } from "../../../playwright.production.config";
import { test, until } from "./client";
import { graphqlHosts } from "./hosts";

const graphqlOrigin =
  process.env.SPELLSOURCE_GRAPHQL_ORIGIN ?? `https://${graphqlHosts[0]}`;

test.use({trace:"off"});

test.describe("headless Mastra backend, SKILL.md bundles, MCP, and spellsource-users sandbox", () => {
  test("executes live MCP skill prompts, RLS project creation, real spellsource-users K8s sandbox runGym validation, and live Mastra GraphQL chat stream", async ({
    page,
    request,
    isMobile,
  }) => {
    test.skip(isMobile, "Backend Mastra + MCP + K8s sandbox integration runs once on desktop");
    test.setTimeout(300_000);

    // AuthoringAgentStatus, like project creation, requires an authenticated user.
    const password = crypto.randomUUID() + "Az9!";
    const createdAccount = await until(
      async () => undefined,
      async () => {
        const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
        const res = await request.post(`${graphqlOrigin}/graphql`, {
          data: {
            query: `mutation CreateMastraE2EAccount($input: CreateAccountInput!) {
              createAccount(input: $input) {
                userEntity { id username }
                accessToken { token }
              }
            }`,
            variables: {
              input: {
                email: `mastra-e2e-${nonce}@spellsource.com`,
                username: `MastraE2E${nonce}`,
                password,
                decks: true,
                guest: false,
              },
            },
          },
        });
        if (!res.ok()) {
          throw new Error(`createAccount HTTP ${res.status()}`);
        }
        const body = await res.json();
        if (body.errors) {
          throw new Error(JSON.stringify(body.errors));
        }
        return body.data.createAccount as {
          userEntity: { id: string; username: string };
          accessToken: { token: string };
        };
      },
      4
    );

    const bearerToken = createdAccount.accessToken.token;
    expect(bearerToken).toBeTruthy();
    const authHeaders = {
      Authorization: `Bearer ${bearerToken}`,
      "Content-Type": "application/json",
    };

    const execute = async <Data, Variables extends Record<string, unknown>>(
      document: TypedDocumentNode<Data, Variables>, variables: Variables
    ): Promise<Data> => {
      const res = await request.post(`${graphqlOrigin}/graphql`, {
        headers: authHeaders, data: { query: print(document), variables },
      });
      expect(res.ok(), `GraphQL HTTP ${res.status()}`).toBe(true);
      const body = await res.json();
      expect(body.errors?.map((e: { message: string }) => e.message) ?? []).toEqual([]);
      return body.data;
    };

    const { authoringAgentStatus } = await execute(AuthoringAgentStatusDocument, {});
    expect(authoringAgentStatus.models.length).toBeGreaterThan(0);
    expect(authoringAgentStatus.skillNames.slice().sort()).toEqual([
      "author-card-code",
      "custom-mechanic-and-card",
      "live-playtest-and-rebalance",
      "new-hero-class",
      "rogue-boss-and-treasures",
      "set-skeleton-and-bulk-balance",
      "spellsource-art",
    ]);

    const { createAuthoringProject: project } = await execute(CreateAuthoringProjectDocument, {
      title: "Mastra E2E Chronomancer Verification", scope: "HERO_CLASS_OR_SET",
    });
    const projectId = project.id;
    expect(projectId).toBeTruthy();
    expect(project.headRevisionId).toBeTruthy();

    // Read the new-hero-class SKILL.md prompt and the triad template over live MCP.
    const mcpPromptRes = await request.post(`${siteURL}/api/mcp`, {
      headers: authHeaders,
      data: {
        jsonrpc: "2.0",
        id: 101,
        method: "prompts/get",
        params: {
          name: "new-hero-class",
          arguments: { goal: "Build the Chronomancer TEAL class triad" },
        },
      },
    });
    expect(mcpPromptRes.ok()).toBe(true);
    const mcpPromptJson = await mcpPromptRes.json();
    expect(mcpPromptJson.result.messages[0].content.text).toContain(
      "New Hero Class End-to-End Authoring"
    );

    const mcpTemplateRes = await request.post(`${siteURL}/api/mcp`, {
      headers: authHeaders,
      data: {
        jsonrpc: "2.0",
        id: 102,
        method: "resources/read",
        params: {
          uri: "spellsource://skills/new-hero-class/references/class-triad-template.json",
        },
      },
    });
    expect(mcpTemplateRes.ok()).toBe(true);
    const mcpTemplateJson = await mcpTemplateRes.json();
    const triadCards = JSON.parse(mcpTemplateJson.result.contents[0].text) as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(triadCards)).toEqual(
      expect.arrayContaining([
        "hero_power_chronomancer",
        "hero_chronomancer",
        "class_chronomancer",
        "token_chrono_wisp",
      ])
    );

    // A guessed symbol can be absent. Exercise semantic lookup, then verify an
    // actual implementation can be read from the same compiler revision.
    const callTool = async (name: string, args: Record<string, unknown>) => {
      const response = await request.post(`${siteURL}/api/mcp`, {
        headers: authHeaders,
        timeout: 100_000,
        data: {
          jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call",
          params: { name, arguments: { projectId, ...args } },
        },
      });
      expect(response.ok()).toBe(true);
      const { result } = await response.json();
      expect(result?.isError, result?.content?.[0]?.text).toBe(false);
      return result.structuredContent;
    };
    const probe = await callTool("search_spellsource", { query: "FreezeSpell" });
    expect(probe.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(Array.isArray(probe.result)).toBe(true);
    const matches = await callTool("search_spellsource", { query: "AddAttributeSpell" });
    expect(matches.commit).toBe(probe.commit);
    const hit = matches.result.find((entry: { excerpt: string }) => entry.excerpt.includes("AddAttributeSpell"));
    expect(hit).toBeDefined();
    expect(hit.commit).toBe(matches.commit);
    const read = await callTool("read_spellsource_source", { commit: hit.commit, path: hit.path, start: hit.start });
    expect(read.result).toMatchObject({ commit: hit.commit, path: hit.path, start: hit.start });
    expect(read.result.excerpt).toContain("AddAttributeSpell");

    // Upsert the Chronomancer triad via /api/mcp tools/call -> upsert_cards
    const upsertRes = await request.post(`${siteURL}/api/mcp`, {
      headers: authHeaders,
      data: {
        jsonrpc: "2.0",
        id: 103,
        method: "tools/call",
        params: {
          name: "upsert_cards",
          arguments: {
            projectId,
            summary: "Upsert Chronomancer class triad and Chrono Wisp token",
            cards: Object.entries(triadCards).map(([cardKey, cardDesc]) => ({
              cardKey,
              cardDesc,
            })),
          },
        },
      },
    });
    expect(upsertRes.ok()).toBe(true);
    const upsertJson = await upsertRes.json();
    expect(upsertJson.result.isError).toBe(false);

    const spell = {cardKey: "token_chrono_wisp", effectCategory: "PROJECTILE", luauPreset: "ember-recall"};
    const lint = await callTool("build_spell_vfx", {...spell, validateOnly: true});
    expect(lint.luauValidation.hooks).toContain("plan_launch");
    expect(lint.luauValidation.programs[0].coverage.covered).toBeGreaterThan(0);
    expect(lint.luauScript.source).toContain("p:contact");
    const cast = await callTool("build_spell_vfx", {...spell, previewOnly: true});
    expect(cast.vfxPreview.metrics).toMatchObject({playback: "plan", scriptApi: 3, motionFps: 60, celFps: 12, contacts: 1});

    // The web skill and the sandbox compiler ship separately. Exercise both with
    // a tagged fragment, since older workers silently spread the whole atlas over every phase.
    const preview = await callTool("build_spell_vfx", {
      cardKey: "token_chrono_wisp",
      effectCategory: "IMPACT",
      fitActor: "Cat",
      target: "Cat",
      previewOnly: true,
      clips: [{ role: "fragment", referenceSheet: "combat_fragments", tag: "mint_cross" }],
    });
    expect(preview.vfxPreview).toMatchObject({
      renderer: "unity-headless",
      metrics: { texelToScreenRatio: 1, afterEndOccupiedPixels: 0, target: "Cat" },
    });
    expect(preview.particleHierarchySpec.root.children).toContainEqual(expect.objectContaining({
      name: "Cinders",
      particleSystem: expect.objectContaining({
        main: expect.objectContaining({ startSize: expect.objectContaining({ constant: 0.16 }) }),
        textureSheetAnimation: expect.objectContaining({
          sprites: [6, 7, 8].map(frameIndex => expect.objectContaining({
            assetPath: "inline://combat_fragments", frameIndex,
          })),
        }),
      }),
    }));

    // Compile, JIT & execute a real Groovy TestBase.runGym test in the isolated
    //    spellsource-users Kubernetes sandbox pod via /api/mcp -> validate_and_test_cards!
    const validateRes = await request.post(`${siteURL}/api/mcp`, {
      headers: authHeaders,
      data: {
        jsonrpc: "2.0",
        id: 104,
        method: "tools/call",
        params: {
          name: "validate_and_test_cards",
          arguments: {
            projectId,
            fuzzGames: 2,
            groovyOrJavaTest: {
              testKey: "ChronoWispRushTest",
              language: "GROOVY",
              source: `
                import net.demilich.metastone.game.cards.Attribute

                runGym { context, player, opponent ->
                  def wisp = playMinionCard(context, player, 'token_chrono_wisp')
                  assert wisp.hasAttribute(Attribute.RUSH)
                }
              `,
            },
          },
        },
      },
    });
    expect(validateRes.ok()).toBe(true);
    const validateJson = await validateRes.json();
    expect(validateJson.result.isError).toBe(false);
    expect(validateJson.result.structuredContent.report.status).toBe("PASSED");
    expect(validateJson.result.structuredContent.report.sandboxBackend).toBe(
      "kubernetes-agent-sandbox"
    );

    // Exercise the same authenticated mutation and replayable stream used by the composer.
    const { sendAuthoringChatMessage: started } = await execute(SendAuthoringChatMessageDocument, {
      input: {
        projectId,
        messagesJson: JSON.stringify([{
          id: `msg-${crypto.randomUUID().slice(0, 8)}`,
          role: "user",
          parts: [{
            type: "text",
            text: 'Load the "new-hero-class" skill, write "Chronomancer TEAL verified" to "/workspace/chronomancer-audit.txt" and run inspect_project_and_catalogue in design_audit mode with primaryKeywords ["Dash"]. Summarize in two sentences.',
          }],
        }]),
      },
    });
    const stream = createClient({
      url: graphqlOrigin.replace(/^http/, "ws") + "/subscriptions",
      connectionParams: { Authorization: authHeaders.Authorization },
      retryAttempts: 0,
    });
    let finished = false;
    try {
      for await (const result of stream.iterate<AuthoringChatStreamSubscription>({
        query: print(AuthoringChatStreamDocument),
        variables: { threadId: started.threadId, messageId: started.messageId },
      })) {
        expect(result.errors?.map(e => e.message) ?? []).toEqual([]);
        const chunk = JSON.parse(result.data!.authoringChatStream.chunkJson);
        expect(chunk.type).not.toBe("error");
        if (chunk.type === "finish") {
          finished = true;
          break;
        }
      }
    } finally {
      await stream.dispose();
    }
    expect(finished).toBe(true);

    // The API bearer above does not sign Chromium into the private project.
    await page.goto("/authoring");
    await page.getByRole("button", {name: "Sign in", exact: true}).click();
    await page.locator("#username").fill(createdAccount.userEntity.username);
    await page.locator("#password").fill(password);
    await page.locator("#kc-login").click();
    await page.waitForURL(/\/authoring/);
    await page.goto(`/authoring/${projectId}`);
    await expect(page.getByRole("textbox", {name: /^Message/})).toBeVisible({timeout: 30_000});
    await expect(page).toHaveURL(new RegExp("/authoring/" + projectId));
  });
});
