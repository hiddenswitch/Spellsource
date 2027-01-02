export type ProjectScope = "SINGLE_CARD" | "HERO_CLASS_OR_SET" | "ROGUE_ENCOUNTER";

export type RevisionSource =
  | "USER_EDIT"
  | "CHAT_TOOL"
  | "BULK_APPLY"
  | "REVERT"
  | "IMPORT";

export type ValidationStatus = "PENDING" | "PASSED" | "FAILED";

/** Non-playable metadata CardTypes excluded from gameplay, decks, and mana-cost checks. */
export const METADATA_CARD_TYPES = new Set(["CLASS", "FORMAT", "MISC_CONTENT"]);
/** CardTypes that default to non-collectible. */
export const NON_COLLECTIBLE_CARD_TYPES = new Set(["HERO", "HERO_POWER", "ENCHANTMENT", "MISC_CONTENT"]);
/** CardTypes excluded from playable deck/encounter card pickers. */
export const NON_PLAYABLE_CARD_TYPES = new Set([
  "HERO",
  "HERO_POWER",
  "ENCHANTMENT",
  "ROGUE_CHOICE",
  ...METADATA_CARD_TYPES,
]);

export interface AuthoringCardSprite {
  named?: string;
  shadow?: string;
  pivot?: "BOTTOM" | "DIMETRIC_2_X1_FLOOR" | "CENTER" | "FLYING";
  flipX?: boolean;
  flipY?: boolean;
  overrideFlip?: boolean;
}

export interface CardLayoutElementOverride {
  visible?: boolean;
  anchorMin?: [number, number];
  anchorMax?: [number, number];
  pivot?: [number, number];
  anchoredPosition?: [number, number];
  sizeDelta?: [number, number];
  scale?: [number, number];
  rotationZ?: number;
  fontSize?: number;
  autoSize?: boolean;
  fontSizeMin?: number;
  fontSizeMax?: number;
  alignment?: string;
  color?: string;
  text?: string;
  spacing?: number;
  padding?: [number, number, number, number];
  preserveAspect?: boolean;
  clipToArtMask?: boolean;
  siblingIndex?: number;
}

export interface CardLayoutSpec {
  version?: string;
  cardSize?: { width: number; height: number };
  fullArt?: boolean;
  showSpellEffectOnCard?: boolean;
  hide?: string[];
  elements?: Record<string, CardLayoutElementOverride>;
}

export interface AuthoringCardDesc {
  id?: string;
  name?: string;
  type?: string;
  heroClass?: string;
  heroClasses?: string[];
  rarity?: string;
  baseManaCost?: number;
  baseAttack?: number;
  baseHp?: number;
  damage?: number;
  durability?: number;
  description?: string;
  heroPower?: string;
  race?: string;
  targetSelection?: string;
  collectible?: boolean;
  fileFormatVersion?: number;
  battlecry?: Record<string, unknown>;
  deathrattle?: Record<string, unknown>;
  spell?: Record<string, unknown>;
  secret?: Record<string, unknown>;
  quest?: Record<string, unknown>;
  trigger?: Record<string, unknown>;
  triggers?: Record<string, unknown>[];
  aura?: Record<string, unknown>;
  auras?: Record<string, unknown>[];
  attributes?: Record<string, unknown>;
  tooltips?: Array<{ keywords?: string[]; text: string }>;
  dynamicDescription?: Record<string, unknown>[];
  art?: {
    primary?: { r: number; g: number; b: number; a: number };
    secondary?: { r: number; g: number; b: number; a: number };
    highlight?: { r: number; g: number; b: number; a: number };
    shadow?: { r: number; g: number; b: number; a: number };
    particleHierarchyJson?: string;
    statusVisualJson?: string;
    vfxProgramJson?: string;
    skinOverridesJson?: string;
    sprite?: AuthoringCardSprite;
    cardSprite?: AuthoringCardSprite;
    battlefieldSprite?: AuthoringCardSprite;
    battlefieldCardSprite?: AuthoringCardSprite;
    spriteShadow?: AuthoringCardSprite;
    cardLayoutJson?: string;
    statusIcon?: string;
    [key: string]: unknown;
  };
  rogueInfo?: Record<string, unknown>;
  [key: string]: unknown;
}

export type AuthoringCardScriptLanguage = "groovy" | "java" | "assemblyscript";

export type AuthoringCardScriptArtifactKind = "VERIFIED_JVM_BYTECODE" | "WASM_BINARY";

export interface AuthoringCardScriptModule {
  moduleId: string;
  language: AuthoringCardScriptLanguage;
  source: string;
  artifactKind: AuthoringCardScriptArtifactKind;
  primaryClassName?: string | null;
  sha256: string;
  payloadBytesLength: number;
  base64Payload: string;
  auxiliaryClassesBase64?: Record<string, string>;
  exportedEntryPoints: string[];
  lifecycleHooks?: string[] | Record<string, string>;
  updatedAt: string;
}

export interface AuthoringCardEntry {
  cardKey: string;
  cardDesc: AuthoringCardDesc;
  artHash?: string | null;
  asepriteUri?: string | null;
  asepriteBase64?: string | null;
  blocklyWorkspace?: Record<string, unknown> | string | null;
  scriptModule?: AuthoringCardScriptModule | null;
  dirtyDescriptionOnly?: boolean;
}

export type CardsMap = Record<string, AuthoringCardEntry>;

export interface RogueEncounterSpec {
  bossHeroCardKey?: string;
  bossHeroPowerCardKey?: string;
  scalingEnchantmentCardKey?: string;
  encounterLevel?: number;
  bossDeckCardIds?: string[];
  deckCardIds?: string[];
  rewardTreasureCardKeys?: string[];
  rogueChoiceCardKeys?: string[];
  seed?: number;
}

export interface AuthoringTestEntry {
  testKey: string;
  language: "JAVA" | "GROOVY";
  source: string;
  targetCardKeys?: string[];
  lastPassed?: boolean;
  lastOutput?: string;
}

export type TestsMap = Record<string, AuthoringTestEntry>;

export interface SandboxCardTestAssertion {
  name: string;
  passed: boolean;
  durationMs: number;
  message?: string;
  transcript?: string[];
}

export interface SandboxValidationReport {
  status: ValidationStatus;
  sandboxBackend: "kubernetes-agent-sandbox" | "local-fallback";
  durationMs: number;
  cardResults: Record<
    string,
    {
      validSchema: boolean;
      jitCompiled: boolean;
      fuzzGamesPlayed: number;
      warnings: string[];
      errors: string[];
    }
  >;
  testAssertions: SandboxCardTestAssertion[];
}

export interface AuthoringRevision {
  id: string;
  projectId: string;
  parentRevisionId?: string | null;
  mergeParentRevisionId?: string | null;
  revisionNumber: number;
  authorSub: string;
  source: RevisionSource;
  summary: string;
  cardsMap: CardsMap;
  encounterSpec?: RogueEncounterSpec | null;
  testsMap: TestsMap;
  validationStatus: ValidationStatus;
  validationReport?: SandboxValidationReport | null;
  createdAt: string;
}

export interface AuthoringChatThread {
  id: string;
  projectId?: string;
  createdBySub?: string;
  title?: string;
  activeRevisionId?: string | null;
  activeSessionId?: string | null;
  generationContextJson: GenerationContextJson;
  isArchived?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface AuthoringProject {
  id: string;
  ownerSub: string;
  slug: string;
  title: string;
  scope: ProjectScope;
  headRevisionId: string;
  headRevision?: AuthoringRevision;
  revisions?: AuthoringRevision[];
  chatThread?: AuthoringChatThread;
  threads?: AuthoringChatThread[];
  defaultStyleSheetArtHash?: string | null;
  defaultPaletteHexes?: string[];
  isShared?: boolean;
  sharedCardKey?: string | null;
  forkedFromProjectId?: string | null;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SharedAuthoringCardPreview {
  projectId: string;
  projectTitle: string;
  scope: ProjectScope;
  headRevisionId: string;
  revisionNumber: number;
  cardKey: string;
  cardDesc: AuthoringCardDesc;
  cardsMap: CardsMap;
  isShared: boolean;
  canEditProject: boolean;
  viewerAuthenticated: boolean;
}

export interface PlayableMatchEntity {
  id: number;
  cardId: string;
  name: string;
  description: string;
  cardType: string;
  entityType: string;
  owner: number;
  manaCost?: number | null;
  baseManaCost?: number | null;
  attack?: number | null;
  baseAttack?: number | null;
  hp?: number | null;
  baseHp?: number | null;
  maxHp?: number | null;
  armor?: number | null;
  mana?: number;
  maxMana?: number;
  playable?: boolean;
  taunt?: boolean;
  location?: {
    zone: string;
    player: number;
    index: number;
  } | null;
  art?: {
    sprite?: { named?: string | null } | null;
  } | null;
}

export interface PlayableSpellAction {
  action: number;
  actionType: string;
  sourceId: number;
  description: string;
  choices?: PlayableSpellAction[];
  targetKeyToActions?: {
    action: number;
    target: number;
    friendlyBattlefieldIndex: number;
  }[];
}

export interface PlayableMatchSnapshot {
  sessionId: string;
  gameId: string;
  playerKey?: string;
  playerSecret: string;
  activeRevisionId?: string;
  turnNumber: number;
  activePlayerId: number;
  summary?: string;
  gameState?: {
    entities: PlayableMatchEntity[];
    isLocalPlayerTurn: boolean;
    turnNumber: number;
    turnState: string;
  } | null;
  actions?: {
    all: PlayableSpellAction[];
  } | null;
  gameOver?: {
    localPlayerWon: boolean;
    winningPlayerId?: number | null;
  } | null;
}

export interface Rfc6902PatchOp {
  op: "add" | "replace" | "remove" | "copy" | "move";
  path: string;
  from?: string;
  value?: unknown;
}

export interface RevisionConflictItem {
  cardKey: string;
  conflictingFields: string[];
  baseCardDesc?: Record<string, unknown> | null;
  headCardDesc?: Record<string, unknown> | null;
  proposedCardDesc?: Record<string, unknown> | null;
}

export interface RevisionConflictPayload {
  kind: "REVISION_CONFLICT";
  projectId: string;
  expectedBaseRevisionId: string;
  actualHeadRevisionId: string;
  conflicts: RevisionConflictItem[];
}

export type BulkBatchStatus =
  | "STAGED"
  | "RECODING"
  | "TESTING"
  | "READY_FOR_REVIEW"
  | "APPLIED"
  | "REVERTED";

export interface BulkRecodeRow {
  cardKey: string;
  originalCardDesc: AuthoringCardEntry["cardDesc"];
  editedFields: Partial<AuthoringCardEntry["cardDesc"]>;
  needsLlmRecode: boolean;
  proposedCardDesc?: AuthoringCardEntry["cardDesc"];
  consistencyWarnings?: string[];
  consistencyErrors?: string[];
  sandboxPassed?: boolean;
  sandboxAssertions?: SandboxCardTestAssertion[];
  approved?: boolean;
}

export interface BulkRecodeBatch {
  id: string;
  projectId: string;
  baseRevisionId: string;
  status: BulkBatchStatus;
  rows: BulkRecodeRow[];
  appliedRevisionId?: string | null;
  createdBySub: string;
  createdAt: string;
}

export type SnapshotCompatibilityMode = "PINNED" | "FAST_FORWARD" | "TRANSPLANT";

export interface AuthoringGameSnapshot {
  sourceSessionId?: string;
  id: string;
  projectId: string;
  parentSnapshotId?: string | null;
  pinnedRevisionId: string;
  label: string;
  cardsManifestJson: CardsMap;
  traceJson: Record<string, unknown>;
  gameStateJson: Record<string, unknown>;
  scenarioSpecJson?: Record<string, unknown> | null;
  turnNumber: number;
  activePlayerId: number;
  behavioralDiffSummary?: string | null;
  compatibilityBadge?: SnapshotCompatibilityMode;
  createdBySub: string;
  createdAt: string;
}

export type LiveSessionMode = "BOT" | "HOTSEAT_STEERED" | "ROGUE_ENCOUNTER";

export interface AuthoringLiveSession {
  id: string;
  projectId: string;
  originSnapshotId?: string | null;
  activeRevisionId: string;
  serverGameId?: string | number | null;
  playerKey?: string;
  playerSecret?: string;
  mode: LiveSessionMode;
  controlledPlayerMask: number;
  status: "ACTIVE" | "PAUSED" | "ENDED";
  compatibilityMode?: SnapshotCompatibilityMode;
  behavioralDiffSummary?: string;
  updatedAt: string;
}

export interface ArtVariationBadgeEntry {
  renderJobId?: string;
  /** Reusable on set retries. Studies, alternatives and other slots are never set portraits. */
  setPortrait?: boolean;
  cardKey?: string;
  badge: string;
  sha256: string;
  artUrl: string;
  preview8xUrl?: string;
  prompt: string;
  width?: number;
  height?: number;
  scale?: number;
  seed: number;
  modelUri: string;
  projection?: "orthogonal" | "iso_2to1";
  backgroundSource?: "border" | "rect" | "none";
  rankScore?: number;
  createdAt: string;
}

export interface ThreadCompactionCheckpoint {
  /** Authoring message ID (inclusive) up to which earlier history has been compacted into `observations`. */
  compactedUpToMessageId: string;
  /** Append-only distilled observation log (Mastra Observational Memory / Codex compact boundary). */
  observations: string;
  /** Monotonic count of compaction passes applied to this thread. */
  compactionCount: number;
  updatedAt: string;
}

export interface GenerationContextJson {
  nextSeriesIndex: number;
  badges: Record<string, ArtVariationBadgeEntry>;
  compaction?: ThreadCompactionCheckpoint;
}

export interface AuthoringStreamEventRecord {
  id?: number;
  threadId: string;
  projectId: string;
  messageId: string;
  seq: number;
  chunkJson: Record<string, unknown>;
  createdAt: string;
}

export interface InlineSpriteSheetSpec {
  name: string;
  base64Png: string;
  gridCols: number;
  gridRows: number;
  frameCount: number;
  fps: number;
  pixelsPerUnit: 50;
  pivotX: number;
  pivotY: number;
}

export interface ParticleHierarchyInlineTextureSpec {
  name: string;
  textureId?: string;
  base64Png: string;
  gridCols: number;
  gridRows: number;
  pixelsPerUnit: 50;
  framesPerSecond?: number;
}

export const actorEventNames = ["attack", "hit", "summon", "death", "trigger", "cast", "heal", "afterAttack"] as const;
export type ActorEventName = typeof actorEventNames[number];
export type ActorEvents = Partial<Record<ActorEventName, {
  mode?: "augment" | "replace";
  tag?: string;
  hierarchy?: Omit<ParticleHierarchySpec, "actorEvents">;
}>>;

// A minion can carry just {actorEvents} in art.particleHierarchyJson.
// With a regular cast or status hierarchy, bindings live beside its root.
export interface ParticleHierarchySpec {
  actorEvents?: ActorEvents;
  luauScript?: {
    apiVersion?: 2 | 3;
    seed?: number;
    source?: string;
    bytecodeB64?: string;
    proceduralSprites?: Array<{
      name: string;
      width: number;
      height: number;
      frameCount: number;
      seed?: number;
      source: string;
      bytecodeB64?: string;
    }>;
  };
  schemaVersion: "1.0";
  effectCategory: "SpellVfx" | "OngoingStatus";
  author?: string;
  description?: string;
  inlineTextures: ParticleHierarchyInlineTextureSpec[];
  root: { name: string; children?: unknown[]; [key: string]: unknown };
}
