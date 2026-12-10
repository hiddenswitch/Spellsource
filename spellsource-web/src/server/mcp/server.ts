import type { GenerationContextJson } from "../../lib/authoring-types";
import { renderCardFramePng } from "../authoring/core/card-png-renderer";
import { renderQrCodePng } from "../authoring/core/qr-png-renderer";
import {
  getStaticCanonicalToolDescriptors,
  SpellsourceToolCore,
} from "../authoring/core/tool-core";
import { canonicalJsonStringify } from "../authoring/core/types";
import { AuthoringGraphQLDataClient } from "../authoring/graphql-data-client";
import { KubernetesAuthoringSandboxClient } from "../authoring/k8s-sandbox-client";
import {
  type AuthoringQuotaManager,
  getAuthoringQuotaManager,
} from "../authoring/quotas";
import {
  listSpellsourceSkillsCatalog,
  readSpellsourceSkillFile,
} from "../mastra/skills-catalog";

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26"] as const;
export type SupportedMcpProtocolVersion = (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number];

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export interface SpellsourceMcpServerOptions {
  userSub: string;
  accessToken?: string;
  email?: string;
  defaultProjectId?: string;
  defaultThreadId?: string;
  gqlClient?: AuthoringGraphQLDataClient;
  sandboxClientFactory?: (userSub: string, projectId: string) => KubernetesAuthoringSandboxClient;
  quotaManager?: AuthoringQuotaManager;
}

export class SpellsourceMcpServer {
  private readonly userSub: string;
  private readonly accessToken?: string;
  private readonly gqlClient: AuthoringGraphQLDataClient;
  private readonly quotaManager: AuthoringQuotaManager;
  private readonly sandboxClientFactory: (
    userSub: string,
    projectId: string
  ) => KubernetesAuthoringSandboxClient;
  private activeProjectId?: string;
  private activeThreadId?: string;
  private initialized = false;

  constructor(options: SpellsourceMcpServerOptions) {
    if (!options.userSub) {
      throw new Error("SpellsourceMcpServer requires an authenticated userSub.");
    }
    this.userSub = options.userSub;
    this.accessToken = options.accessToken;
    this.activeProjectId = options.defaultProjectId;
    this.activeThreadId = options.defaultThreadId;
    this.gqlClient =
      options.gqlClient ??
      new AuthoringGraphQLDataClient({
        userSub: options.userSub,
        accessToken: options.accessToken ?? "",
        email: options.email,
      });
    this.quotaManager = options.quotaManager ?? getAuthoringQuotaManager();
    this.sandboxClientFactory =
      options.sandboxClientFactory ??
      ((userSub, projectId) => new KubernetesAuthoringSandboxClient({ userSub, projectId }));
  }

  public isInitialized(): boolean {
    return this.initialized;
  }

  private async resolveProjectContext(explicitProjectId?: string, explicitThreadId?: string): Promise<{
    projectId: string;
    threadId: string;
    core: SpellsourceToolCore;
  }> {
    let projectId = explicitProjectId?.trim() || this.activeProjectId;
    if (!projectId) {
      const existing = await this.gqlClient.listProjects();
      if (existing.length > 0) {
        projectId = existing[0].id;
      } else {
        const created = await this.gqlClient.createProject({
          title: "MCP Authoring Workspace",
          scope: "SINGLE_CARD",
        });
        projectId = created.id;
      }
      this.activeProjectId = projectId;
    }

    const thread = await this.gqlClient.ensureChatThread(
      projectId,
      explicitThreadId?.trim() || (projectId === this.activeProjectId ? this.activeThreadId : undefined)
    );
    if (projectId === this.activeProjectId) {
      this.activeThreadId = thread.id;
    }

    let generationContext: GenerationContextJson = thread.generationContextJson ?? {
      nextSeriesIndex: 0,
      badges: {},
    };

    const core = new SpellsourceToolCore({
      accessToken: this.accessToken,
      userSub: this.userSub,
      projectId,
      threadId: thread.id,
      gqlClient: this.gqlClient,
      sandboxClient: this.sandboxClientFactory(this.userSub, projectId),
      quotaManager: this.quotaManager,
      getHeadState: async () => {
        const latest = await this.gqlClient.getProject(projectId!);
        if (!latest) {
          throw new Error(`Project ${projectId} not found or access denied.`);
        }
        return {
          headRevisionId: latest.headRevisionId,
          cardsMap: latest.headRevision?.cardsMap ?? {},
          encounterSpec: latest.headRevision?.encounterSpec ?? null,
          testsMap: latest.headRevision?.testsMap ?? {},
          generationContext,
        };
      },
      onGenerationContextUpdated: async (nextCtx) => {
        generationContext = nextCtx;
      },
    });

    return { projectId, threadId: thread.id, core };
  }

  async handleRawJson(rawJson: string): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
    }
    return this.handlePayload(parsed);
  }

  async handlePayload(payload: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request: empty JSON-RPC batch" },
        };
      }
      const responses: JsonRpcResponse[] = [];
      for (const item of payload) {
        const res = await this.handleSingleMessage(item);
        if (res !== null) responses.push(res);
      }
      return responses.length > 0 ? responses : null;
    }
    return this.handleSingleMessage(payload);
  }

  private async handleSingleMessage(msg: unknown): Promise<JsonRpcResponse | null> {
    if (!msg || typeof msg !== "object") {
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request: expected JSON-RPC object" },
      };
    }
    const req = msg as Partial<JsonRpcRequest>;
    const isNotification = !("id" in req) || req.id === undefined;
    const id = req.id ?? null;

    if (req.jsonrpc !== "2.0" || typeof req.method !== "string" || req.method.trim().length === 0) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid Request: jsonrpc='2.0' and string method are required" },
      };
    }

    try {
      const result = await this.dispatchMethod(req.method, (req.params ?? {}) as Record<string, unknown>);
      if (isNotification) return null;
      return {
        jsonrpc: "2.0",
        id,
        result,
      };
    } catch (err) {
      if (isNotification) return null;
      if (err instanceof McpJsonRpcError) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: err.code,
            message: err.message,
            ...(err.data !== undefined ? { data: err.data } : {}),
          },
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  private async dispatchMethod(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "initialize": {
        const requestedVersion =
          typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        const negotiated: SupportedMcpProtocolVersion = (
          SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]
        ).includes(requestedVersion)
          ? (requestedVersion as SupportedMcpProtocolVersion)
          : "2025-03-26";
        this.initialized = true;
        return {
          protocolVersion: negotiated,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: {
            name: "spellsource-authoring-mcp",
            version: "0.10.0",
          },
          instructions:
            "Spellsource Card, Pixel Art, Constructed Deck, Sandbox & Live Match MCP Server.",
        };
      }

      case "notifications/initialized":
      case "notifications/cancelled": {
        this.initialized = true;
        return {};
      }

      case "ping": {
        return {};
      }

      case "tools/list": {
        const descriptors = getStaticCanonicalToolDescriptors();
        return {
          tools: descriptors.map((d) => ({
            name: d.name,
            description: d.description,
            inputSchema: d.jsonSchema,
          })),
        };
      }

      case "tools/call": {
        const toolName = typeof params.name === "string" ? params.name.trim() : "";
        if (!toolName) {
          throw new McpJsonRpcError(-32602, "Invalid params: tools/call requires string 'name'");
        }
        const rawArgs =
          params.arguments && typeof params.arguments === "object"
            ? { ...(params.arguments as Record<string, unknown>) }
            : {};

        const explicitProjectId =
          typeof rawArgs.projectId === "string" ? rawArgs.projectId : undefined;
        const explicitThreadId =
          typeof rawArgs.threadId === "string" ? rawArgs.threadId : undefined;
        if (explicitProjectId && toolName !== "manage_collection_decks_and_invites") {
          delete rawArgs.projectId;
        }
        if (explicitThreadId) {
          delete rawArgs.threadId;
        }

        const staticDescriptors = getStaticCanonicalToolDescriptors();
        if (!staticDescriptors.some((d) => d.name === toolName)) {
          throw new McpJsonRpcError(-32602, `Unknown Spellsource MCP tool: '${toolName}'`);
        }

        try {
          const { core } = await this.resolveProjectContext(explicitProjectId, explicitThreadId);
          const descriptor = core.getCanonicalToolDescriptors().find((d) => d.name === toolName)!;
          const out = await descriptor.execute(rawArgs);
          const content: Array<Record<string, unknown>> = [
            { type: "text", text: out.summaryText },
            ...(out.media ?? []).filter(m => m.base64Data).map((m) => ({
              type: "image",
              data: m.base64Data,
              mimeType: m.mimeType,
            })),
            ...(out.resources ?? []).map((r) => ({
              type: "resource",
              resource: {
                uri: r.uri,
                mimeType: r.mimeType,
                text: r.text,
              },
            })),
          ];
          return {
            content,
            structuredContent: out.structured,
            isError: false,
          };
        } catch (toolError) {
          const errText = toolError instanceof Error ? toolError.message : String(toolError);
          return {
            content: [{ type: "text", text: `Tool error (${toolName}): ${errText}` }],
            isError: true,
          };
        }
      }

      case "resources/templates/list": {
        return {
          resourceTemplates: [
            {
              uriTemplate: "spellsource://skills/{skillName}/SKILL.md",
              name: "Spellsource Agent Skill Bundle (SKILL.md)",
              mimeType: "text/markdown",
            },
            {
              uriTemplate: "spellsource://skills/{skillName}/references/{fileName}",
              name: "Spellsource Agent Skill Reference File",
              mimeType: "text/markdown",
            },
            {
              uriTemplate: "spellsource://projects/{projectId}",
              name: "Spellsource Authoring Project",
              mimeType: "application/json",
            },
            {
              uriTemplate: "spellsource://projects/{projectId}/cards/{cardKey}.json",
              name: "Canonical Spellsource CardDesc JSON",
              mimeType: "application/json",
            },
            {
              uriTemplate: "spellsource://projects/{projectId}/cards/{cardKey}.png",
              name: "Rendered Spellsource Card Frame PNG",
              mimeType: "image/png",
            },
            {
              uriTemplate: "spellsource://invites/{inviteId}/qr.png",
              name: "Rendered PvP Match Invite QR Code PNG",
              mimeType: "image/png",
            },
          ],
        };
      }

      case "prompts/list": {
        const skills = listSpellsourceSkillsCatalog();
        return {
          prompts: skills.map((s) => ({
            name: s.name,
            description: s.description,
            arguments: [
              {
                name: "goal",
                description: "Specific authoring request or design brief to execute with this skill.",
                required: false,
              },
            ],
          })),
        };
      }

      case "prompts/get": {
        const promptName = typeof params.name === "string" ? params.name.trim() : "";
        if (!promptName) {
          throw new McpJsonRpcError(-32602, "Invalid params: prompts/get requires string 'name'");
        }
        const skill = listSpellsourceSkillsCatalog().find((s) => s.name === promptName);
        if (!skill) {
          throw new McpJsonRpcError(-32602, `Unknown Spellsource skill prompt: '${promptName}'`);
        }
        const promptArgs =
          params.arguments && typeof params.arguments === "object"
            ? (params.arguments as Record<string, unknown>)
            : {};
        const goal = typeof promptArgs.goal === "string" ? promptArgs.goal.trim() : "";
        const refSummary =
          skill.references.length > 0
            ? `\n\nBundled references (readable via resources/read):\n${skill.references
                .map((r) => `- spellsource://skills/${skill.name}/references/${r}`)
                .join("\n")}`
            : "";
        return {
          description: skill.description,
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `${skill.instructions}${refSummary}${
                  goal ? `\n\n---\nUser Authoring Goal:\n${goal}` : ""
                }`,
              },
            },
          ],
        };
      }

      case "resources/list": {
        const projects = await this.gqlClient.listProjects();
        const resources: Array<{
          uri: string;
          name: string;
          mimeType: string;
          description?: string;
        }> = [
          {
            uri: "spellsource://skills",
            name: "Spellsource Agent Skills Catalog",
            mimeType: "application/json",
            description: "All Spellsource SKILL.md bundles and bundled reference files.",
          },
          {
            uri: "spellsource://projects",
            name: "Authoring Projects",
            mimeType: "application/json",
            description: "All Spellsource authoring projects owned by the authenticated user.",
          },
          {
            uri: "spellsource://decks",
            name: "Constructed Decks",
            mimeType: "application/json",
            description: "Hydrated constructed decks, mana curves, and validation reports.",
          },
        ];

        for (const skill of listSpellsourceSkillsCatalog()) {
          resources.push({
            uri: `spellsource://skills/${skill.name}/SKILL.md`,
            name: `Skill: ${skill.name}`,
            mimeType: "text/markdown",
            description: skill.description,
          });
          for (const refFile of skill.references) {
            const readRef = readSpellsourceSkillFile(skill.name, `references/${refFile}`);
            resources.push({
              uri: `spellsource://skills/${skill.name}/references/${refFile}`,
              name: `Skill Reference (${skill.name}): ${refFile}`,
              mimeType: readRef?.mimeType ?? "text/markdown",
            });
          }
        }

        for (const p of projects) {
          resources.push({
            uri: `spellsource://projects/${p.id}`,
            name: `Project: ${p.title}`,
            mimeType: "application/json",
          });
          const full = await this.gqlClient.getProject(p.id);
          for (const [cardKey, entry] of Object.entries(full?.headRevision?.cardsMap ?? {})) {
            const encodedKey = encodeURIComponent(cardKey);
            resources.push({
              uri: `spellsource://projects/${p.id}/cards/${encodedKey}.json`,
              name: `${entry.cardDesc.name || cardKey} (CardDesc JSON)`,
              mimeType: "application/json",
            });
            resources.push({
              uri: `spellsource://projects/${p.id}/cards/${encodedKey}.png`,
              name: `${entry.cardDesc.name || cardKey} (Rendered Card PNG)`,
              mimeType: "image/png",
            });
          }
        }
        return { resources };
      }

      case "resources/read": {
        const uri = typeof params.uri === "string" ? params.uri.trim() : "";
        if (!uri) {
          throw new McpJsonRpcError(-32602, "Invalid params: resources/read requires string 'uri'");
        }
        return this.readResourceByUri(uri);
      }

      default:
        throw new McpJsonRpcError(-32601, `Method not found: '${method}'`);
    }
  }

  private async readResourceByUri(uri: string): Promise<{ contents: Array<Record<string, unknown>> }> {
    if (uri === "spellsource://skills") {
      const skills = listSpellsourceSkillsCatalog().map((s) => ({
        name: s.name,
        description: s.description,
        skillUri: `spellsource://skills/${s.name}/SKILL.md`,
        references: s.references.map((r) => `spellsource://skills/${s.name}/references/${r}`),
      }));
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: canonicalJsonStringify({ skills }, 2),
          },
        ],
      };
    }

    const skillMatch = uri.match(/^spellsource:\/\/skills\/([a-z0-9-]+)\/(.+)$/);
    if (skillMatch) {
      const skillName = skillMatch[1];
      const subpath = decodeURIComponent(skillMatch[2]);
      const found = readSpellsourceSkillFile(skillName, subpath);
      if (!found) {
        throw new McpJsonRpcError(-32602, `Skill resource not found: ${uri}`);
      }
      return {
        contents: [
          {
            uri,
            mimeType: found.mimeType,
            text: found.content,
          },
        ],
      };
    }

    if (uri === "spellsource://projects") {
      const projects = await this.gqlClient.listProjects();
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: canonicalJsonStringify({ projects }, 2),
          },
        ],
      };
    }

    if (uri === "spellsource://decks") {
      const saved = await this.gqlClient.listSavedContent();
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: canonicalJsonStringify({ decks: saved.decks }, 2),
          },
        ],
      };
    }

    const inviteQrMatch = uri.match(/^spellsource:\/\/invites\/([^/]+)\/qr\.png$/);
    if (inviteQrMatch) {
      const inviteId = decodeURIComponent(inviteQrMatch[1]);
      const invite = await this.gqlClient.inspectMatchInvite(inviteId);
      const joinUrl = invite?.joinUrl ?? `https://spellsource.com/game?room=${inviteId}`;
      const qr = await renderQrCodePng(joinUrl, {
        caption: `SPELLSOURCE ROOM ${inviteId.slice(0, 8).toUpperCase()}`,
      });
      return {
        contents: [
          {
            uri,
            mimeType: "image/png",
            blob: qr.base64Data,
          },
        ],
      };
    }

    const cardMatch = uri.match(/^spellsource:\/\/projects\/([^/]+)\/cards\/(.+)\.(json|png)$/);
    if (cardMatch) {
      const projectId = decodeURIComponent(cardMatch[1]);
      const cardKey = decodeURIComponent(cardMatch[2]);
      const ext = cardMatch[3];
      const project = await this.gqlClient.getProject(projectId);
      const entry = project?.headRevision?.cardsMap?.[cardKey];
      if (!project || !entry) {
        throw new McpJsonRpcError(-32602, `Card resource not found: ${uri}`);
      }
      if (ext === "json") {
        return {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: canonicalJsonStringify(entry.cardDesc, 2),
            },
          ],
        };
      }
      const png = await renderCardFramePng(cardKey, entry);
      return {
        contents: [
          {
            uri,
            mimeType: "image/png",
            blob: png.base64Data,
          },
        ],
      };
    }

    const projectMatch = uri.match(/^spellsource:\/\/projects\/([^/]+)$/);
    if (projectMatch) {
      const projectId = decodeURIComponent(projectMatch[1]);
      const project = await this.gqlClient.getProject(projectId);
      if (!project) {
        throw new McpJsonRpcError(-32602, `Project resource not found: ${uri}`);
      }
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: canonicalJsonStringify(project, 2),
          },
        ],
      };
    }

    throw new McpJsonRpcError(-32602, `Unsupported or unknown resource URI: ${uri}`);
  }
}

export class McpJsonRpcError extends Error {
  public readonly code: number;
  public readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "McpJsonRpcError";
    this.code = code;
    this.data = data;
  }
}
