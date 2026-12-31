import type { ApolloClient } from "@apollo/client";
import {
  MutateAuthoringProjectActionDocument,
  MutateAuthoringSharePlayDocument,
  type AuthoringPendingChangeItemFieldsFragment,
  type AuthoringProjectFieldsFragment,
  type AuthoringRevisionFieldsFragment,
  type AuthoringThreadSummaryFieldsFragment,
} from "../__generated__/client";
import type { AuthoringChatThreadSummary } from "../components/authoring/ConversationSwitcherBar";
import type {
  ArtVariationBadgeEntry,
  AuthoringCardDesc,
  AuthoringChatThread,
  AuthoringGameSnapshot,
  AuthoringProject,
  AuthoringRevision,
  CardsMap,
  RevisionSource,
  RogueEncounterSpec,
  TestsMap,
} from "./authoring-types";
import type { PendingChangeItem } from "../server/authoring/pending-changes-service";

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function hydrateAuthoringRevisionFromGql(
  rev: AuthoringRevisionFieldsFragment | null | undefined
): AuthoringRevision | undefined {
  if (!rev) return undefined;
  return {
    id: rev.id,
    projectId: rev.projectId,
    revisionNumber: rev.revisionNumber,
    parentRevisionId: rev.parentRevisionId ?? null,
    authorSub: "",
    source: (rev.source as RevisionSource) ?? "USER_EDIT",
    summary: rev.summary,
    cardsMap: safeJsonParse<CardsMap>(rev.cardsMapJson, {}),
    testsMap: safeJsonParse<TestsMap>(rev.testsMapJson, {}),
    encounterSpec: rev.encounterSpecJson
      ? safeJsonParse<RogueEncounterSpec | null>(rev.encounterSpecJson, null)
      : null,
    validationStatus: "PASSED",
    createdAt: rev.createdAt,
  };
}

export function hydrateAuthoringThreadFromGql(
  thread: AuthoringThreadSummaryFieldsFragment | null | undefined
):
  | (AuthoringChatThread &
      AuthoringChatThreadSummary & {
        projectId: string;
        createdBySub: string;
        createdAt: string;
      })
  | undefined {
  if (!thread) return undefined;
  return {
    id: thread.id,
    projectId: thread.projectId,
    projectTitle: thread.projectTitle ?? undefined,
    createdBySub: thread.createdBySub,
    title: thread.title,
    activeRevisionId: thread.activeRevisionId ?? null,
    activeSessionId: thread.activeSessionId ?? null,
    generationContextJson: {
      nextSeriesIndex: 1,
      badges: safeJsonParse<Record<string, ArtVariationBadgeEntry>>(thread.badgesJson, {}),
    },
    isArchived: thread.isArchived,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  };
}

export function hydrateAuthoringProjectFromGql(
  gqlProject: AuthoringProjectFieldsFragment | null | undefined
): {
  project: AuthoringProject & {
    threads: Array<
      NonNullable<ReturnType<typeof hydrateAuthoringThreadFromGql>>
    >;
  };
  snapshots: AuthoringGameSnapshot[];
} | null {
  if (!gqlProject) return null;
  const headRevision = hydrateAuthoringRevisionFromGql(gqlProject.headRevision);
  const revisions = (gqlProject.revisions ?? [])
    .map(hydrateAuthoringRevisionFromGql)
    .filter((r): r is AuthoringRevision => Boolean(r));
  const chatThread = hydrateAuthoringThreadFromGql(gqlProject.chatThread);
  const threads = (gqlProject.threads ?? [])
    .map(hydrateAuthoringThreadFromGql)
    .filter((t): t is NonNullable<ReturnType<typeof hydrateAuthoringThreadFromGql>> =>
      Boolean(t)
    );
  const snapshots = (gqlProject.snapshots ?? [])
    .map((s) => safeJsonParse<AuthoringGameSnapshot | null>(s.snapshotJson, null))
    .filter((s): s is AuthoringGameSnapshot => Boolean(s));

  return {
    project: {
      id: gqlProject.id,
      ownerSub: gqlProject.ownerSub,
      slug: gqlProject.id,
      title: gqlProject.title,
      scope: gqlProject.scope as AuthoringProject["scope"],
      isShared: gqlProject.isShared,
      sharedCardKey: gqlProject.sharedCardKey ?? null,
      isArchived: false,
      defaultStyleSheetArtHash: gqlProject.defaultStyleSheetArtHash ?? null,
      defaultPaletteHexes: gqlProject.defaultPaletteHexes ?? [],
      headRevisionId: gqlProject.headRevisionId,
      headRevision,
      revisions,
      chatThread,
      threads,
      createdAt: gqlProject.createdAt,
      updatedAt: gqlProject.updatedAt,
    },
    snapshots,
  };
}

export function hydratePendingChangeItemFromGql(
  item: AuthoringPendingChangeItemFieldsFragment
): PendingChangeItem {
  return {
    id: item.id,
    cardKey: item.cardKey,
    title: item.title,
    category: item.category as PendingChangeItem["category"],
    summary: item.summary,
    ...(item.thumbnailUrl ? { thumbnailUrl: item.thumbnailUrl } : {}),
    ...(item.cardDescJson
      ? { cardDesc: safeJsonParse<AuthoringCardDesc | undefined>(item.cardDescJson, undefined) }
      : {}),
    ...(item.proposalSource ? { proposalSource: item.proposalSource } : {}),
    ...(item.bespritedVersionId ? { bespritedVersionId: item.bespritedVersionId } : {}),
    ...(item.effectHierarchyJson ? { effectHierarchyJson: item.effectHierarchyJson } : {}),
    ...(item.messageId ? { messageId: item.messageId } : {}),
    ...(item.toolCallId ? { toolCallId: item.toolCallId } : {}),
  };
}

async function executeJsonActionMutation<
  T extends Record<string, unknown>,
  TField extends "mutateAuthoringProjectAction" | "mutateAuthoringSharePlay"
>(
  apolloClient: ApolloClient,
  mutation: typeof MutateAuthoringProjectActionDocument | typeof MutateAuthoringSharePlayDocument,
  fieldName: TField,
  operation: string,
  payload: Record<string, unknown>,
  options?: { signal?: AbortSignal; accessToken?: string }
): Promise<{ status: number; error?: string } & T> {
  const res = await apolloClient.mutate({
    mutation: mutation as typeof MutateAuthoringProjectActionDocument,
    variables: {
      operation,
      payloadJson: JSON.stringify(payload),
    },
    context: {
      ...(options?.signal ? { fetchOptions: { signal: options.signal } } : {}),
      ...(options?.accessToken
        ? { headers: { Authorization: `Bearer ${options.accessToken}` } }
        : {}),
    },
  });
  const raw = (res.data as Record<string, string | undefined> | undefined)?.[fieldName];
  if (!raw) {
    throw new Error(`Empty GraphQL response from ${fieldName}.`);
  }
  return JSON.parse(raw) as { status: number; error?: string } & T;
}

export async function executeProjectActionGql<
  T extends Record<string, unknown> = Record<string, unknown>
>(
  apolloClient: ApolloClient,
  operation: string,
  payload: Record<string, unknown>,
  options?: { signal?: AbortSignal; accessToken?: string }
): Promise<{ status: number; error?: string } & T> {
  return executeJsonActionMutation<T, "mutateAuthoringProjectAction">(
    apolloClient,
    MutateAuthoringProjectActionDocument,
    "mutateAuthoringProjectAction",
    operation,
    payload,
    options
  );
}

export async function executeSharePlayActionGql<
  T extends Record<string, unknown> = Record<string, unknown>
>(
  apolloClient: ApolloClient,
  operation: string,
  payload: Record<string, unknown>,
  options?: { signal?: AbortSignal; accessToken?: string }
): Promise<{ status: number; error?: string } & T> {
  return executeJsonActionMutation<T, "mutateAuthoringSharePlay">(
    apolloClient,
    MutateAuthoringSharePlayDocument,
    "mutateAuthoringSharePlay",
    operation,
    payload,
    options
  );
}

export async function ensureBrowserKeycloakGuestToken(options?: {
  allowCreate?: boolean;
  decks?: boolean;
}): Promise<string | undefined> {
  const { getSession, signIn } = await import("next-auth/react");
  const existing = await getSession();
  const existingToken = existing?.token?.error
    ? undefined
    : (existing?.token?.accessToken as string | undefined);
  if (existingToken) {
    return existingToken;
  }
  if (options?.allowCreate === false) {
    return undefined;
  }
  const guestResult = await signIn("keycloak-guest", {
    redirect: false,
    decks: options?.decks ? "true" : "false",
  });
  if (!guestResult?.ok || guestResult.error) {
    return undefined;
  }
  const refreshed = await getSession();
  return refreshed?.token?.error
    ? undefined
    : (refreshed?.token?.accessToken as string | undefined);
}
