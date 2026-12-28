import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  KubernetesSandbox,
  PodFilesystem,
} from "@appmana-public/mastra-provider-kubernetes";
import type { RequestContext } from "@mastra/core/request-context";
import {
  LocalFilesystem,
  LocalSkillSource,
  Workspace,
} from "@mastra/core/workspace";
import {
  authoringSandboxNamespace,
  buildJavaWorkspaceImageVolumeSpec,
  projectWorkspaceId,
  sandboxUploadLabels,
  authoringSandboxTemplate,
} from "../authoring/k8s-sandbox-client";
import { getServerConfig } from "../config";
import { resolveEffectiveSkillsBaseRoot } from "./skills-catalog";

export const MASTRA_CTX_USER_SUB = "spellsource.userSub";
export const MASTRA_CTX_PROJECT_ID = "spellsource.projectId";
export const MASTRA_CTX_THREAD_ID = "spellsource.threadId";
export const MASTRA_CTX_MODEL = "spellsource.model";
export const MASTRA_CTX_TOOLS = "spellsource.tools";

const k8sSandboxMemo = new Map<string, KubernetesSandbox>();

export function isKubernetesSandboxEnvironment(): boolean {
  const cfg = getServerConfig();
  return cfg.inKubernetesCluster || cfg.authoring.sandbox.requireKubernetes;
}

export function buildSpellsourceKubernetesSandbox(params: {
  userSub: string;
  projectId: string;
  templateName?: string;
  idleTimeoutSeconds?: number;
  kubeconfigPath?: string;
}): KubernetesSandbox {
  const workspaceId = projectWorkspaceId(params.userSub, params.projectId);
  const kubeconfigPath =
    params.kubeconfigPath ?? getServerConfig().authoring.sandbox.kubeconfigPath;
  const javaVolumeSpec = buildJavaWorkspaceImageVolumeSpec();
  return new KubernetesSandbox({
    id: workspaceId,
    namespace: authoringSandboxNamespace(),
    sandboxTemplateName:
      params.templateName ??
      authoringSandboxTemplate(),
    ...(javaVolumeSpec.enabled ? { extraVolumeMounts: javaVolumeSpec.volumeMounts } : {}),
    workingDir: "/workspace",
    idleTimeoutSeconds: params.idleTimeoutSeconds ?? 900,
    timeout: 60_000,
    readyTimeoutMs: 120_000,
    toolInventory: [
      "java (JDK 25)",
      "python3.13",
      "sandbox-runner-cli",
    ],
    labels: sandboxUploadLabels(params.userSub),
    annotations: {
      "spellsource.appmana.com/project-id": params.projectId,
    },
    auth: {
      strategy: "static",
      ...(kubeconfigPath ? { kubeconfigPath } : {}),
    },
  });
}

function readContextTenant(requestContext: RequestContext): {
  userSub: string;
  projectId: string;
  workspaceId: string;
} {
  const userSub = String(requestContext.get(MASTRA_CTX_USER_SUB) ?? "").trim();
  const projectId = String(requestContext.get(MASTRA_CTX_PROJECT_ID) ?? "").trim();
  if (!userSub || !projectId) {
    throw new Error(
      "Spellsource Mastra Workspace requires spellsource.userSub and spellsource.projectId on RequestContext."
    );
  }
  return {
    userSub,
    projectId,
    workspaceId: projectWorkspaceId(userSub, projectId),
  };
}

function resolveMemoizedKubernetesSandbox(requestContext: RequestContext): KubernetesSandbox {
  const { userSub, projectId, workspaceId } = readContextTenant(requestContext);
  const existing = k8sSandboxMemo.get(workspaceId);
  if (existing) {
    return existing;
  }
  const created = buildSpellsourceKubernetesSandbox({ userSub, projectId });
  if (k8sSandboxMemo.size >= 256) {
    const oldestKey = k8sSandboxMemo.keys().next().value;
    if (oldestKey) {
      k8sSandboxMemo.delete(oldestKey);
    }
  }
  k8sSandboxMemo.set(workspaceId, created);
  return created;
}

function resolveLocalWorkspaceDir(requestContext: RequestContext): string {
  const { workspaceId } = readContextTenant(requestContext);
  const dir = path.join(os.tmpdir(), "spellsource-mastra-workspaces", workspaceId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function createSpellsourceAuthoringWorkspace(options?: {
  forceKubernetes?: boolean;
}): Workspace {
  const useKubernetes = options?.forceKubernetes ?? isKubernetesSandboxEnvironment();
  const skillSource = new LocalSkillSource({
    basePath: resolveEffectiveSkillsBaseRoot(),
  });

  if (useKubernetes) {
    return new Workspace({
      id: "spellsource-authoring-workspace",
      name: "Spellsource Authoring Workspace",
      skillSource,
      skills: ["skills"],
      instructions: {
        dynamicSandbox: "placeholder",
      },
      sandboxCacheKey: ({ requestContext }) => {
        const userSub = String(requestContext.get(MASTRA_CTX_USER_SUB) ?? "").trim();
        const projectId = String(requestContext.get(MASTRA_CTX_PROJECT_ID) ?? "").trim();
        return userSub && projectId ? projectWorkspaceId(userSub, projectId) : undefined;
      },
      sandbox: ({ requestContext }) => resolveMemoizedKubernetesSandbox(requestContext),
      filesystem: ({ requestContext }) =>
        new PodFilesystem(resolveMemoizedKubernetesSandbox(requestContext)),
    });
  }

  return new Workspace({
    id: "spellsource-authoring-workspace",
    name: "Spellsource Authoring Workspace",
    skillSource,
    skills: ["skills"],
    filesystem: ({ requestContext }) =>
      new LocalFilesystem({
        basePath: resolveLocalWorkspaceDir(requestContext),
      }),
  });
}
