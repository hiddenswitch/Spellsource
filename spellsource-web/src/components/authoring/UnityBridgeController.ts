import {reportClientFailure} from "../../lib/workshop-client-error";

export type UnityAuthoringMode =
  | "card_preview"
  | "board_preview"
  | "vfx_preview"
  | "live_match";

export type UnityBridgeAction =
  | "configure_session"
  | "set_authoring_mode"
  | "upsert_draft_cards"
  | "connect_authoring_match"
  | "load_visual_snapshot"
  | "get_game_state"
  | "get_session_token"
  | "submit_game_action"
  | "submit_mulligan"
  | "nav_snapshot"
  | "nav_focus"
  | "nav_move"
  | "nav_submit"
  | "nav_cancel"
  | "render_scene_dom"
  | "clear_scene_dom"
  | "step_scene_dom"
  | "load_hierarchy_json"
  | "control_particles"
  | "ping"
  | (string & {});

export interface SpellsourceUnityInstance {
  Module?: {HEAPU32?: Uint32Array};
  Quit: () => Promise<void>;
  SendMessage?: (gameObject: string, methodName: string, jsonPayload?: string) => void;
}

export interface NormalizedUnityBridgeCommand extends Record<string, unknown> {
  action: UnityBridgeAction;
  hierarchyJson?: string;
}

export interface UnitySpriteMeasurement {
  cardId?: string;
  widthPx?: number;
  heightPx?: number;
  pixelsPerUnit?: number;
  pivotX?: number;
  pivotY?: number;
  boundsWorld?: { width: number; height: number };
  [key: string]: unknown;
}

export interface UnityInboundBridgeEvent {
  type: string;
  timestamp: number;
  payload: Record<string, unknown>;
}

export interface UnityInternalEntitySnapshot {
  id: number;
  cardId: string;
  name: string;
  description: string;
  cardType: string;
  entityType: string;
  rarity: string;
  owner: number;
  zone: string;
  zoneIndex: number;
  boardPosition: number;
  manaCost: number;
  baseManaCost: number;
  attack: number;
  baseAttack: number;
  hp: number;
  baseHp: number;
  maxHp: number;
  armor: number;
  durability: number;
  playable: boolean;
  taunt: boolean;
  divineShield: boolean;
  charge: boolean;
  rush: boolean;
  stealth: boolean;
  lifesteal: boolean;
  poisonous: boolean;
  windfury: boolean;
  battlecry: boolean;
  deathrattles: boolean;
  frozen: boolean;
  silenced: boolean;
  summoningSickness: boolean;
  cannotAttack: boolean;
  immune: boolean;
  destroyed: boolean;
  spriteNamed: string;
  hasCustomRuntimeSprite: boolean;
}

export interface UnityInternalPlayerSnapshot {
  playerId: number;
  playerEntityId: number | null;
  heroEntityId: number | null;
  heroCardId: string;
  heroName: string;
  hp: number;
  maxHp: number;
  armor: number;
  attack: number;
  mana: number;
  maxMana: number;
  lockedMana: number;
  heroPowerEntityId: number | null;
  heroPowerCardId: string;
  heroPowerName: string;
  heroPowerCost: number;
  heroPowerPlayable: boolean;
  weaponEntityId: number | null;
  weaponCardId: string;
  weaponAttack: number;
  weaponDurability: number;
  deckCount: number;
  handCount: number;
  battlefieldCount: number;
  graveyardCount: number;
  tombstoneStage: number;
  secretCount: number;
  hand: UnityInternalEntitySnapshot[];
  battlefield: UnityInternalEntitySnapshot[];
  graveyard: UnityInternalEntitySnapshot[];
  discover: UnityInternalEntitySnapshot[];
}

export interface UnityInternalLegalActionSnapshot {
  sourceEntityId: number;
  actionIndex: number;
  actionType: string;
  description: string;
  targetCount: number;
  choiceCount: number;
}

export interface UnityInternalGameState {
  ok: boolean;
  action: string;
  sceneName: string;
  authoringMode: string;
  hideMenuNavigation: boolean;
  graphqlUrl: string;
  authenticated: boolean;
  isClientReady: boolean;
  userId: string;
  username: string;
  sessionPhase: string;
  canSendGameActions: boolean;
  currentRoute: number;
  hasGameController: boolean;
  localPlayerId: number;
  turnNumber: number;
  turnState: string;
  isLocalPlayerTurn: boolean;
  progressState: string;
  turnCommandsEnabled: boolean;
  lastRequestId: string;
  isGameOver: boolean;
  localPlayerWon: boolean;
  winningPlayerId: number | null;
  totalEntityCount: number;
  powerHistoryCount?: number;
  powerHistoryHoverSummary?: string | null;
  completedRecordedCasts?: number;
  recordedCastVisible?: boolean;
  recordedCastSource?: number;
  recordedCastTarget?: number;
  recordedCastTargets?: number[];
  recordedCastPhase?: string;
  recordedAutoPlay?: boolean;
  recordedInput?: string | null;
  recordedActionsIssued?: number;
  recordedTargetDisappeared?: boolean;
  recordedLaunch?: {
    seed?: number;
    sourceId?: number;
    targetId?: number;
    targetIds?: number[];
    sourceWorld?: [number, number, number];
    targetWorld?: [number, number, number];
  } | null;
  recordedRenderSample?: {
    sourcePos?: [number, number, number];
    targetPos?: [number, number, number];
    effectPos?: [number, number, number];
    effectFootprint?: [number, number];
    targetFootprint?: [number, number];
    tangentDeg?: number;
  } | null;
  recordedStatusLifecycle?: {
    stage?: string;
    hostEntityId?: number;
    statusKind?: string;
    stacks?: number;
    providers?: string[];
    activeLoop?: boolean;
    hostSlotIndex?: number;
    hostSpriteName?: string;
  } | null;
  localPlayer: UnityInternalPlayerSnapshot;
  opposingPlayer: UnityInternalPlayerSnapshot;
  legalActions: UnityInternalLegalActionSnapshot[];
  registeredDraftCardIds: string[];
  activeParticleSystemCount: number;
  activeParticleSystemNames: string[];
  activeParticleCount: number;
}

export interface UnitySessionAuthSnapshot {
  ok: boolean;
  action: "get_session_token";
  authenticated: boolean;
  userId: string;
  username: string;
  graphqlUrl: string;
  token: string;
}

export interface UnityBridgeTelemetry {
  ready: boolean;
  activeMode: UnityAuthoringMode;
  lastBridgeEvent: UnityInboundBridgeEvent | null;
  internalGameState: UnityInternalGameState | null;
  spriteMeasurements: UnitySpriteMeasurement | null;
  fps: number | null;
  matchConnected: boolean;
  lastError: string | null;
  queuedCommandCount: number;
  dispatchedCommandCount: number;
}

export interface StageHeroSummary {
  name: string;
  hp: number;
  armor: number;
  mana: number;
  maxMana: number;
}

export interface StageEntitySummary {
  id: string;
  name: string;
  cardType: string;
  zone: "BATTLEFIELD" | "HAND";
  owner: 0 | 1;
  manaCost?: number;
  attack?: number;
  hp?: number;
  taunt?: boolean;
  description?: string;
  spriteNamed?: string;
}

export interface StageVfxSummary {
  hierarchyLoaded: boolean;
  effectCategory: string;
  emitterNames: string[];
  playbackAction: "play" | "restart" | "pause" | "stop" | "simulate" | "idle";
  simulationTime: number;
}

export interface StageMatchConnectionSummary {
  connecting: boolean;
  connected: boolean;
  playerKey?: string;
  hasPlayerSecret: boolean;
  roomCode?: string;
  joinUrl?: string;
  matchKind: "IDLE" | "AUTHORING_DRAFT" | "CONSTRUCTED_PVP" | "AI_MATCH";
}

export interface UnityStageMirrorState {
  activeMode: UnityAuthoringMode;
  selectedCardId?: string;
  stagedCards: StageEntitySummary[];
  boardEntities: StageEntitySummary[];
  friendlyHero: StageHeroSummary;
  opponentHero: StageHeroSummary;
  sceneDomTitle?: string;
  sceneDomStep: number;
  vfx: StageVfxSummary;
  match: StageMatchConnectionSummary;
}

export interface UnitySessionConfiguration {
  pointerMode?: "auto" | "touch" | "mouse";
  embeddedMatch?: boolean;
  receiptRecovery?: boolean;
  graphqlUrl: string;
  wsUrl: string;
  accessToken: string;
  hideMenuNavigation: boolean;
}

export type UnityBridgeSubscriber = (
  telemetry: UnityBridgeTelemetry,
  stage: UnityStageMirrorState
) => void;

export const WEBGL_COMMAND_CUSTOM_EVENT = "spellsource:webgl-command";

type RawBridgeEventListener = (rawEvent: unknown) => void;

interface WindowMultiplexerState {
  installed: boolean;
  originalHandler?: RawBridgeEventListener;
  listeners: Set<RawBridgeEventListener>;
  dispatcher?: RawBridgeEventListener;
}

export type UnityNavDirection = "left" | "right" | "up" | "down";

export interface UnityNavItemSnapshot {
  navId: string;
  zoneKind: string;
  entityId: number;
  label: string;
  isGameplayAction: boolean;
  interactable: boolean;
  selected: boolean;
}

export interface UnityNavSnapshotResult {
  ok: boolean;
  mode: string;
  spectatorMode: boolean;
  focusedNavId: string;
  focusedObjectName: string;
  activeScopeTargets: string[];
  navigables: UnityNavItemSnapshot[];
}

export interface UnityNavActionResult {
  ok: boolean;
  reason: string;
  mode: string;
  focusedNavId: string;
  focusedObjectName: string;
}

export interface UnityNavAutomationClient {
  snapshot: () => UnityNavSnapshotResult | null;
  focus: (navId: string) => UnityNavActionResult | null;
  move: (direction: UnityNavDirection) => UnityNavActionResult | null;
  submit: () => UnityNavActionResult | null;
  cancel: () => UnityNavActionResult | null;
}

declare global {
  interface Window {
    __spellsourceUnityInstance?: SpellsourceUnityInstance;
    __lastUnityWebComponentBridgeEvent?: unknown;
    __spellsourceUnityGameState?: UnityInternalGameState;
    __spellsourceUnitySessionAuth?: UnitySessionAuthSnapshot;
    __spellsourceInspectUnityGameState?: () => UnityInternalGameState | null;
    __spellsourceInspectUnitySessionAuth?: () => UnitySessionAuthSnapshot | null;
    __spellsourceNav?: UnityNavAutomationClient;
    onUnityWebComponentBridgeEvent?: RawBridgeEventListener;
    __spellsourceUnityBridgeMux?: WindowMultiplexerState;
  }
}

const VALID_MODES: ReadonlySet<string> = new Set<UnityAuthoringMode>([
  "card_preview",
  "board_preview",
  "vfx_preview",
  "live_match",
]);

function isAuthoringMode(value: unknown): value is UnityAuthoringMode {
  return typeof value === "string" && VALID_MODES.has(value);
}

/**
 * Normalizes outbound Unity bridge commands so legacy callers (`command`,
 * `particleHierarchyJson`) map cleanly to `AuthoringGameBridge.cs` fields
 * (`action`, `hierarchyJson`).
 */
export function normalizeUnityBridgeCommand(
  rawPayload: Record<string, unknown>
): NormalizedUnityBridgeCommand {
  const clone: Record<string, unknown> = { ...rawPayload };

  const rawAction =
    typeof clone.action === "string" && clone.action.trim().length > 0
      ? clone.action.trim()
      : typeof clone.command === "string" && clone.command.trim().length > 0
      ? clone.command.trim()
      : "ping";

  clone.action = rawAction;
  if ("command" in clone) {
    delete clone.command;
  }

  if (
    (clone.hierarchyJson === undefined || clone.hierarchyJson === null) &&
    typeof clone.particleHierarchyJson === "string"
  ) {
    clone.hierarchyJson = clone.particleHierarchyJson;
  }
  if ("particleHierarchyJson" in clone) {
    delete clone.particleHierarchyJson;
  }

  return clone as NormalizedUnityBridgeCommand;
}

/**
 * Parses a raw inbound bridge event emitted by Unity C# (`jslib` string or JS object).
 */
export function parseUnityInboundBridgeEvent(rawEvent: unknown): UnityInboundBridgeEvent {
  const timestamp = Date.now();
  if (typeof rawEvent === "string") {
    const trimmed = rawEvent.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const eventType = String(
          parsed.event ?? parsed.type ?? parsed.action ?? parsed.status ?? "message"
        );
        return { type: eventType, timestamp, payload: parsed };
      } catch {
        return { type: trimmed || "message", timestamp, payload: { raw: rawEvent } };
      }
    }
    return { type: trimmed || "message", timestamp, payload: { raw: rawEvent } };
  }

  if (rawEvent && typeof rawEvent === "object") {
    const obj = rawEvent as Record<string, unknown>;
    const eventType = String(
      obj.event ?? obj.type ?? obj.action ?? obj.status ?? "message"
    );
    return { type: eventType, timestamp, payload: obj };
  }

  return { type: "unknown", timestamp, payload: { value: rawEvent } };
}

function getOrCreateWindowMux(win: Window): WindowMultiplexerState {
  if (win.__spellsourceUnityBridgeMux) {
    // Capture any handler assigned externally after our mux was installed
    if (
      typeof win.onUnityWebComponentBridgeEvent === "function" &&
      win.onUnityWebComponentBridgeEvent !== win.__spellsourceUnityBridgeMux.dispatcher
    ) {
      win.__spellsourceUnityBridgeMux.originalHandler = win.onUnityWebComponentBridgeEvent;
      win.onUnityWebComponentBridgeEvent = win.__spellsourceUnityBridgeMux.dispatcher;
    }
    return win.__spellsourceUnityBridgeMux;
  }

  const state: WindowMultiplexerState = {
    installed: false,
    originalHandler:
      typeof win.onUnityWebComponentBridgeEvent === "function"
        ? win.onUnityWebComponentBridgeEvent
        : undefined,
    listeners: new Set<RawBridgeEventListener>(),
  };

  const dispatcher: RawBridgeEventListener = (rawEvent: unknown) => {
    if (typeof state.originalHandler === "function" && state.originalHandler !== dispatcher) {
      try {
        state.originalHandler(rawEvent);
      } catch {
        // Isolate external listener failures from bridge telemetry
      }
    }
    for (const fn of Array.from(state.listeners)) {
      try {
        fn(rawEvent);
      } catch {
        // Isolate individual subscribers
      }
    }
  };

  state.dispatcher = dispatcher;
  win.__spellsourceUnityBridgeMux = state;
  return state;
}

export function subscribeWindowBridgeEvents(
  listener: RawBridgeEventListener,
  targetWindow?: Window
): () => void {
  const win = targetWindow ?? (typeof window !== "undefined" ? window : undefined);
  if (!win) {
    return () => undefined;
  }

  const mux = getOrCreateWindowMux(win);
  if (
    !mux.installed ||
    win.onUnityWebComponentBridgeEvent !== mux.dispatcher
  ) {
    if (
      typeof win.onUnityWebComponentBridgeEvent === "function" &&
      win.onUnityWebComponentBridgeEvent !== mux.dispatcher
    ) {
      mux.originalHandler = win.onUnityWebComponentBridgeEvent;
    }
    win.onUnityWebComponentBridgeEvent = mux.dispatcher;
    mux.installed = true;
  }

  mux.listeners.add(listener);

  return () => {
    mux.listeners.delete(listener);
    if (mux.listeners.size === 0 && win.onUnityWebComponentBridgeEvent === mux.dispatcher) {
      win.onUnityWebComponentBridgeEvent = mux.originalHandler;
      mux.installed = false;
    }
  };
}

function createInitialStageState(initialMode: UnityAuthoringMode = "card_preview"): UnityStageMirrorState {
  return {
    activeMode: initialMode,
    selectedCardId: undefined,
    stagedCards: [],
    boardEntities: [],
    friendlyHero: {
      name: "Authoring Hero",
      hp: 30,
      armor: 0,
      mana: 10,
      maxMana: 10,
    },
    opponentHero: {
      name: "Sandbox Opponent",
      hp: 30,
      armor: 0,
      mana: 10,
      maxMana: 10,
    },
    sceneDomTitle: undefined,
    sceneDomStep: 0,
    vfx: {
      hierarchyLoaded: false,
      effectCategory: "SpellVfx",
      emitterNames: [],
      playbackAction: "idle",
      simulationTime: 0,
    },
    match: {
      connecting: false,
      connected: false,
      playerKey: undefined,
      hasPlayerSecret: false,
      roomCode: undefined,
      joinUrl: undefined,
      matchKind: "IDLE",
    },
  };
}

function parseVfxHierarchySummary(hierarchyJson: string): {
  effectCategory: string;
  emitterNames: string[];
} {
  try {
    const parsed = JSON.parse(hierarchyJson) as {
      effectCategory?: string;
      root?: { name?: string; children?: Array<{ name?: string }> };
    };
    const children = Array.isArray(parsed.root?.children) ? parsed.root!.children! : [];
    const emitterNames = children
      .map((child) => (typeof child?.name === "string" ? child.name : ""))
      .filter((name) => name.length > 0);
    if (emitterNames.length === 0 && typeof parsed.root?.name === "string") {
      emitterNames.push(parsed.root.name);
    }
    return {
      effectCategory:
        typeof parsed.effectCategory === "string" ? parsed.effectCategory : "SpellVfx",
      emitterNames,
    };
  } catch {
    return {
      effectCategory: "SpellVfx",
      emitterNames: ["InvalidJsonHierarchy"],
    };
  }
}

function parseEntityRecord(raw: unknown, index: number, defaultZone: "BATTLEFIELD" | "HAND" = "BATTLEFIELD"): StageEntitySummary | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const ownerNum = item.owner === 1 || item.player === 1 ? 1 : 0;
  const rawZone = typeof item.zone === "string" ? item.zone.toUpperCase() : defaultZone;
  const zone: "BATTLEFIELD" | "HAND" = rawZone === "HAND" ? "HAND" : "BATTLEFIELD";
  return {
    id: String(item.id ?? item.cardId ?? `entity_${index}`),
    name: String(item.name ?? item.cardId ?? `Entity ${index + 1}`),
    cardType: String(item.cardType ?? item.type ?? "MINION").toUpperCase(),
    zone,
    owner: ownerNum,
    manaCost:
      typeof item.manaCost === "number"
        ? item.manaCost
        : typeof item.baseManaCost === "number"
        ? item.baseManaCost
        : undefined,
    attack:
      typeof item.attack === "number"
        ? item.attack
        : typeof item.baseAttack === "number"
        ? item.baseAttack
        : undefined,
    hp:
      typeof item.hp === "number"
        ? item.hp
        : typeof item.baseHp === "number"
        ? item.baseHp
        : undefined,
    taunt: Boolean(item.taunt ?? (item.attributes as Record<string, unknown> | undefined)?.TAUNT),
    description: typeof item.description === "string" ? item.description : undefined,
    spriteNamed:
      typeof item.spriteNamed === "string"
        ? item.spriteNamed
        : typeof ((item.art as Record<string, unknown> | undefined)?.sprite as Record<string, unknown> | undefined)?.named === "string"
        ? String(((item.art as Record<string, unknown>).sprite as Record<string, unknown>).named)
        : undefined,
  };
}

export class UnityBridgeController {
  private instance: SpellsourceUnityInstance | null = null;
  private managingLifecycle = false;
  private ready = false;
  private readySignalReceived = false;
  private sessionConfigured = false;
  private sessionConfig: UnitySessionConfiguration | null = null;
  private queue: NormalizedUnityBridgeCommand[] = [];
  private dispatchedCount = 0;

  private activeMode: UnityAuthoringMode;
  private lastBridgeEvent: UnityInboundBridgeEvent | null = null;
  private internalGameState: UnityInternalGameState | null = null;
  private spriteMeasurements: UnitySpriteMeasurement | null = null;
  private fps: number | null = null;
  private matchConnected = false;
  private lastError: string | null = null;

  private stage: UnityStageMirrorState;
  private subscribers = new Set<UnityBridgeSubscriber>();
  private cleanupWindowListeners: (() => void) | null = null;
  private dispatchedToolCallIds = new Set<string>();

  constructor(initialMode: UnityAuthoringMode = "card_preview") {
    this.activeMode = initialMode;
    this.stage = createInitialStageState(initialMode);
  }

  public attachToWindow(targetWindow?: Window): () => void {
    this.detachFromWindow();
    const win = targetWindow ?? (typeof window !== "undefined" ? window : undefined);
    if (!win) {
      return () => undefined;
    }

    const unsubBridge = subscribeWindowBridgeEvents((raw) => {
      this.handleInboundBridgeEvent(raw);
    }, win);
    win.__spellsourceInspectUnityGameState = () => this.inspectUnityGameState(win);
    win.__spellsourceInspectUnitySessionAuth = () => this.inspectUnitySessionAuth(win);
    win.__spellsourceNav = {
      snapshot: () => this.navSnapshot(win),
      focus: (navId: string) => this.navFocus(navId, win),
      move: (direction: UnityNavDirection) => this.navMove(direction, win),
      submit: () => this.navSubmit(win),
      cancel: () => this.navCancel(win),
    };

    const onCustomCommand = (ev: Event) => {
      const detail = (ev as CustomEvent<unknown>).detail;
      if (!detail) return;
      if (Array.isArray(detail)) {
        this.dispatchBatch(detail.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object")));
        return;
      }
      if (typeof detail === "object") {
        const obj = detail as Record<string, unknown>;
        if (Array.isArray(obj.commands)) {
          this.dispatchBatch(
            obj.commands.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
          );
          return;
        }
        if (obj.command && typeof obj.command === "object" && !("action" in obj)) {
          this.dispatchCommand(obj.command as Record<string, unknown>);
          return;
        }
        this.dispatchCommand(obj);
      }
    };

    win.addEventListener(WEBGL_COMMAND_CUSTOM_EVENT, onCustomCommand);

    const cleanup = () => {
      unsubBridge();
      win.removeEventListener(WEBGL_COMMAND_CUSTOM_EVENT, onCustomCommand);
    };
    this.cleanupWindowListeners = cleanup;
    return cleanup;
  }

  public detachFromWindow(): void {
    if (this.cleanupWindowListeners) {
      this.cleanupWindowListeners();
      this.cleanupWindowListeners = null;
    }
  }

  public subscribe(listener: UnityBridgeSubscriber): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  public setSessionConfig(config: UnitySessionConfiguration): void {
    this.sessionConfig = { ...config };
    if (this.ready && this.resolveSendTarget()) {
      this.sendSessionConfigureNow(this.sessionConfig);
    }
  }

  public beginBootLifecycle(): void {
    this.managingLifecycle = true;
  }

  public endBootLifecycle(): void {
    this.managingLifecycle = false;
  }

  public isManagingLifecycle(): boolean {
    return this.managingLifecycle;
  }

  public attachUnityInstance(
    instance: SpellsourceUnityInstance | null,
    options?: { markReadyImmediately?: boolean }
  ): void {
    this.instance = instance;
    if (!instance) {
      this.ready = false;
      this.readySignalReceived = false;
      this.sessionConfigured = false;
      this.notifySubscribers();
      return;
    }
    if (options?.markReadyImmediately || this.readySignalReceived) {
      this.transitionToReadyAndFlush();
    } else {
      this.notifySubscribers();
    }
  }

  public setBootError(errorMessage: string | null): void {
    this.lastError = errorMessage;
    this.notifySubscribers();
  }

  public hasDispatchedToolCall(toolCallId: string): boolean {
    return this.dispatchedToolCallIds.has(toolCallId);
  }

  public dispatchToolCallCommandsOnce(
    toolCallId: string,
    commands: Record<string, unknown>[]
  ): boolean[] {
    if (!toolCallId || commands.length === 0) return [];
    if (this.dispatchedToolCallIds.has(toolCallId)) {
      return [];
    }
    this.dispatchedToolCallIds.add(toolCallId);
    return this.dispatchBatch(commands);
  }

  public dispatchCommand(rawPayload: Record<string, unknown>): boolean {
    const normalized = normalizeUnityBridgeCommand(rawPayload);
    this.applyOutboundCommandToStage(normalized);

    const target = this.resolveSendTarget();
    if (!this.ready || !target) {
      if (normalized.action === "configure_session") {
        // Keep only the freshest configure_session at the front of the boot queue
        this.queue = [
          normalized,
          ...this.queue.filter((cmd) => cmd.action !== "configure_session"),
        ];
      } else {
        // A loading WebGL player only needs the latest consecutive seek.
        const previous = this.queue.at(-1);
        if (normalized.action === "control_particles" && normalized.playbackAction === "simulate" &&
            previous?.action === normalized.action && previous.playbackAction === "simulate") {
          this.queue.pop();
        }
        this.queue.push(normalized);
      }
      this.notifySubscribers();
      return false;
    }

    if (normalized.action === "configure_session") {
      this.sessionConfigured = true;
    } else if (!this.sessionConfigured && this.sessionConfig) {
      this.sendSessionConfigureNow(this.sessionConfig);
    }

    this.invokeUnitySendMessage(target, normalized);
    this.notifySubscribers();
    return true;
  }

  public dispatchBatch(commands: Record<string, unknown>[]): boolean[] {
    return commands.map((cmd) => this.dispatchCommand(cmd));
  }

  public handleInboundBridgeEvent(rawEvent: unknown): UnityInboundBridgeEvent {
    const parsed = parseUnityInboundBridgeEvent(rawEvent);
    this.lastBridgeEvent = parsed;

    const payload = parsed.payload;
    const normalizedType = parsed.type.toLowerCase();

    if (isAuthoringMode(payload.mode)) {
      this.activeMode = payload.mode;
      this.stage = { ...this.stage, activeMode: payload.mode };
    } else if (isAuthoringMode(payload.activeMode)) {
      this.activeMode = payload.activeMode;
      this.stage = { ...this.stage, activeMode: payload.activeMode };
    }

    if (typeof payload.fps === "number" && Number.isFinite(payload.fps)) {
      this.fps = payload.fps;
    }

    if (
      normalizedType === "get_game_state" ||
      normalizedType === "game_state_changed" ||
      payload.action === "get_game_state" ||
      payload.action === "game_state_changed"
    ) {
      this.applyInternalGameStatePayload(payload);
    }

    if (
      normalizedType === "sprite_measurements" ||
      normalizedType === "spritemeasurements" ||
      (payload.spriteMeasurements && typeof payload.spriteMeasurements === "object")
    ) {
      const measurementObj =
        payload.spriteMeasurements && typeof payload.spriteMeasurements === "object"
          ? (payload.spriteMeasurements as UnitySpriteMeasurement)
          : (payload as UnitySpriteMeasurement);
      this.spriteMeasurements = { ...measurementObj };
    }

    if (
      normalizedType === "match_connected" ||
      payload.matchConnected === true ||
      payload.connected === true
    ) {
      this.matchConnected = true;
      this.stage = {
        ...this.stage,
        match: {
          ...this.stage.match,
          connecting: false,
          connected: true,
          playerKey:
            typeof payload.playerKey === "string"
              ? payload.playerKey
              : this.stage.match.playerKey,
        },
      };
    } else if (
      normalizedType === "match_disconnected" ||
      payload.matchConnected === false
    ) {
      this.matchConnected = false;
      this.stage = {
        ...this.stage,
        match: {
          ...this.stage.match,
          connecting: false,
          connected: false,
        },
      };
    }

    if (
      normalizedType === "error" ||
      normalizedType === "bridge_error" ||
      typeof payload.error === "string"
    ) {
      this.lastError =
        typeof payload.error === "string"
          ? payload.error
          : typeof payload.message === "string"
          ? payload.message
          : "Unity bridge reported an error";
      reportClientFailure("unity.bridge", this.lastError);
    }

    if (normalizedType === "ready" || payload.ready === true) {
      this.readySignalReceived = true;
      if (this.resolveSendTarget()) {
        this.transitionToReadyAndFlush();
        return parsed;
      }
    }

    this.notifySubscribers();
    return parsed;
  }

  public getQueuedCommands(): NormalizedUnityBridgeCommand[] {
    return this.queue.map((cmd) => ({ ...cmd }));
  }

  private executeNavCommand<T>(
    payload: Record<string, unknown>,
    targetWindow?: Window
  ): T | null {
    const win = targetWindow ?? (typeof window !== "undefined" ? window : undefined);
    const target = this.resolveSendTarget() ?? win?.__spellsourceUnityInstance ?? null;
    if (!target || typeof target.SendMessage !== "function") {
      return null;
    }
    try {
      target.SendMessage(
        "UnityWebComponentBridge",
        "ExecuteBridgeCommandJson",
        JSON.stringify(payload)
      );
      this.dispatchedCount += 1;
    } catch {
      return null;
    }
    const raw = win?.__lastUnityWebComponentBridgeEvent;
    if (!raw) return null;
    if (typeof raw === "string") {
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    }
    return raw as T;
  }

  public navSnapshot(targetWindow?: Window): UnityNavSnapshotResult | null {
    return this.executeNavCommand<UnityNavSnapshotResult>({ action: "nav_snapshot" }, targetWindow);
  }

  public navFocus(navId: string, targetWindow?: Window): UnityNavActionResult | null {
    return this.executeNavCommand<UnityNavActionResult>({ action: "nav_focus", navId }, targetWindow);
  }

  public navMove(direction: UnityNavDirection, targetWindow?: Window): UnityNavActionResult | null {
    return this.executeNavCommand<UnityNavActionResult>({ action: "nav_move", direction }, targetWindow);
  }

  public navSubmit(targetWindow?: Window): UnityNavActionResult | null {
    return this.executeNavCommand<UnityNavActionResult>({ action: "nav_submit" }, targetWindow);
  }

  public navCancel(targetWindow?: Window): UnityNavActionResult | null {
    return this.executeNavCommand<UnityNavActionResult>({ action: "nav_cancel" }, targetWindow);
  }

  public inspectUnityGameState(targetWindow?: Window): UnityInternalGameState | null {
    const win = targetWindow ?? (typeof window !== "undefined" ? window : undefined);
    const target = this.resolveSendTarget() ?? win?.__spellsourceUnityInstance ?? null;
    if (target && typeof target.SendMessage === "function") {
      try {
        target.SendMessage(
          "UnityWebComponentBridge",
          "ExecuteBridgeCommandJson",
          JSON.stringify({ action: "get_game_state" })
        );
        this.dispatchedCount += 1;
      } catch {
        // Fall through to latest cached state if WASM bridge is still booting
      }
    }
    if (win?.__spellsourceUnityGameState?.ok) {
      this.applyInternalGameStatePayload(
        win.__spellsourceUnityGameState as unknown as Record<string, unknown>
      );
      this.notifySubscribers();
      return this.internalGameState;
    }
    const raw = win?.__lastUnityWebComponentBridgeEvent;
    if (raw) {
      const parsedObj =
        typeof raw === "string"
          ? (() => {
              try {
                return JSON.parse(raw) as Record<string, unknown>;
              } catch {
                return null;
              }
            })()
          : (raw as Record<string, unknown>);
      if (
        parsedObj &&
        parsedObj.ok === true &&
        (parsedObj.action === "get_game_state" || parsedObj.action === "game_state_changed")
      ) {
        this.applyInternalGameStatePayload(parsedObj);
        this.notifySubscribers();
      }
    }
    return this.internalGameState;
  }

  public inspectUnitySessionAuth(targetWindow?: Window): UnitySessionAuthSnapshot | null {
    const win = targetWindow ?? (typeof window !== "undefined" ? window : undefined);
    const target = this.resolveSendTarget() ?? win?.__spellsourceUnityInstance ?? null;
    if (target && typeof target.SendMessage === "function") {
      try {
        target.SendMessage(
          "UnityWebComponentBridge",
          "ExecuteBridgeCommandJson",
          JSON.stringify({ action: "get_session_token" })
        );
        this.dispatchedCount += 1;
      } catch {
        // Ignore if WASM bridge is not ready yet
      }
    }
    if (win?.__spellsourceUnitySessionAuth?.ok) {
      return win.__spellsourceUnitySessionAuth;
    }
    const raw = win?.__lastUnityWebComponentBridgeEvent;
    if (!raw) return null;
    try {
      const parsedObj =
        typeof raw === "string"
          ? (JSON.parse(raw) as Record<string, unknown>)
          : (raw as Record<string, unknown>);
      if (parsedObj.ok === true && parsedObj.action === "get_session_token") {
        return parsedObj as unknown as UnitySessionAuthSnapshot;
      }
    } catch {
      return null;
    }
    return null;
  }

  private applyInternalGameStatePayload(payload: Record<string, unknown>): void {
    const state = payload as unknown as UnityInternalGameState;
    this.internalGameState = state;
    const isLive =
      state.sessionPhase === "Live" ||
      (typeof state.totalEntityCount === "number" && state.totalEntityCount > 0);
    if (isLive) {
      this.matchConnected = true;
      this.stage = {
        ...this.stage,
        match: {
          ...this.stage.match,
          connecting: false,
          connected: true,
        },
      };
    }
    if (state.localPlayer && typeof state.localPlayer === "object") {
      this.stage.friendlyHero = {
        name: state.localPlayer.heroName || this.stage.friendlyHero.name,
        hp: typeof state.localPlayer.hp === "number" ? state.localPlayer.hp : this.stage.friendlyHero.hp,
        armor:
          typeof state.localPlayer.armor === "number"
            ? state.localPlayer.armor
            : this.stage.friendlyHero.armor,
        mana:
          typeof state.localPlayer.mana === "number"
            ? state.localPlayer.mana
            : this.stage.friendlyHero.mana,
        maxMana:
          typeof state.localPlayer.maxMana === "number"
            ? state.localPlayer.maxMana
            : this.stage.friendlyHero.maxMana,
      };
      if (Array.isArray(state.localPlayer.hand)) {
        this.stage.stagedCards = state.localPlayer.hand.map((c) => ({
          id: String(c.id ?? c.cardId),
          name: c.name || c.cardId,
          cardType: c.cardType || "CARD",
          zone: "HAND",
          owner: 0,
          manaCost: c.manaCost,
          attack: c.attack,
          hp: c.hp,
          taunt: c.taunt,
          description: c.description,
          spriteNamed: c.spriteNamed,
        }));
      }
    }
    if (state.opposingPlayer && typeof state.opposingPlayer === "object") {
      this.stage.opponentHero = {
        name: state.opposingPlayer.heroName || this.stage.opponentHero.name,
        hp:
          typeof state.opposingPlayer.hp === "number"
            ? state.opposingPlayer.hp
            : this.stage.opponentHero.hp,
        armor:
          typeof state.opposingPlayer.armor === "number"
            ? state.opposingPlayer.armor
            : this.stage.opponentHero.armor,
        mana:
          typeof state.opposingPlayer.mana === "number"
            ? state.opposingPlayer.mana
            : this.stage.opponentHero.mana,
        maxMana:
          typeof state.opposingPlayer.maxMana === "number"
            ? state.opposingPlayer.maxMana
            : this.stage.opponentHero.maxMana,
      };
    }
    const localBoard = Array.isArray(state.localPlayer?.battlefield)
      ? state.localPlayer.battlefield
      : [];
    const oppBoard = Array.isArray(state.opposingPlayer?.battlefield)
      ? state.opposingPlayer.battlefield
      : [];
    if (localBoard.length > 0 || oppBoard.length > 0) {
      this.stage.boardEntities = [
        ...oppBoard.map((m) => ({
          id: String(m.id ?? m.cardId),
          name: m.name || m.cardId,
          cardType: m.cardType || "MINION",
          zone: "BATTLEFIELD" as const,
          owner: 1 as const,
          manaCost: m.manaCost,
          attack: m.attack,
          hp: m.hp,
          taunt: m.taunt,
          description: m.description,
          spriteNamed: m.spriteNamed,
        })),
        ...localBoard.map((m) => ({
          id: String(m.id ?? m.cardId),
          name: m.name || m.cardId,
          cardType: m.cardType || "MINION",
          zone: "BATTLEFIELD" as const,
          owner: 0 as const,
          manaCost: m.manaCost,
          attack: m.attack,
          hp: m.hp,
          taunt: m.taunt,
          description: m.description,
          spriteNamed: m.spriteNamed,
        })),
      ];
    }
  }

  public getTelemetry(): UnityBridgeTelemetry {
    return {
      ready: this.ready,
      activeMode: this.activeMode,
      lastBridgeEvent: this.lastBridgeEvent,
      internalGameState: this.internalGameState,
      spriteMeasurements: this.spriteMeasurements
        ? { ...this.spriteMeasurements }
        : null,
      fps: this.fps,
      matchConnected: this.matchConnected,
      lastError: this.lastError,
      queuedCommandCount: this.queue.length,
      dispatchedCommandCount: this.dispatchedCount,
    };
  }

  public getStageState(): UnityStageMirrorState {
    return {
      ...this.stage,
      stagedCards: [...this.stage.stagedCards],
      boardEntities: [...this.stage.boardEntities],
      friendlyHero: { ...this.stage.friendlyHero },
      opponentHero: { ...this.stage.opponentHero },
      vfx: {
        ...this.stage.vfx,
        emitterNames: [...this.stage.vfx.emitterNames],
      },
      match: { ...this.stage.match },
    };
  }

  public reset(initialMode: UnityAuthoringMode = "card_preview"): void {
    this.instance = null;
    this.managingLifecycle = false;
    this.ready = false;
    this.readySignalReceived = false;
    this.sessionConfigured = false;
    this.sessionConfig = null;
    this.queue = [];
    this.dispatchedCount = 0;
    this.activeMode = initialMode;
    this.lastBridgeEvent = null;
    this.internalGameState = null;
    this.spriteMeasurements = null;
    this.fps = null;
    this.matchConnected = false;
    this.lastError = null;
    this.stage = createInitialStageState(initialMode);
    this.dispatchedToolCallIds.clear();
    this.notifySubscribers();
  }

  private resolveSendTarget(): SpellsourceUnityInstance | null {
    if (this.instance && typeof this.instance.SendMessage === "function") {
      return this.instance;
    }
    if (
      typeof window !== "undefined" &&
      window.__spellsourceUnityInstance &&
      typeof window.__spellsourceUnityInstance.SendMessage === "function"
    ) {
      return window.__spellsourceUnityInstance;
    }
    return null;
  }

  private sendSessionConfigureNow(config: UnitySessionConfiguration): void {
    const target = this.resolveSendTarget();
    if (!target) return;
    this.sessionConfigured = true;
    const cmd = normalizeUnityBridgeCommand({
      action: "configure_session",
      graphqlUrl: config.graphqlUrl,
      wsUrl: config.wsUrl,
      accessToken: config.accessToken,
      hideMenuNavigation: config.hideMenuNavigation,
      ...(config.pointerMode ? {pointerMode:config.pointerMode} : {}),
      ...(config.embeddedMatch ? { embeddedMatch: true, receiptRecovery: config.receiptRecovery === true } : {}),
    });
    this.invokeUnitySendMessage(target, cmd);
  }

  private transitionToReadyAndFlush(): void {
    const target = this.resolveSendTarget();
    if (!target) {
      this.notifySubscribers();
      return;
    }

    this.ready = true;

    const pending = [...this.queue];
    this.queue = [];

    const queuedConfigureIdx = pending.findIndex((c) => c.action === "configure_session");
    if (queuedConfigureIdx >= 0) {
      const [queuedConfig] = pending.splice(queuedConfigureIdx, 1);
      this.sessionConfigured = true;
      this.invokeUnitySendMessage(target, queuedConfig);
    } else if (!this.sessionConfigured && this.sessionConfig) {
      this.sendSessionConfigureNow(this.sessionConfig);
    }

    for (const cmd of pending) {
      this.invokeUnitySendMessage(target, cmd);
    }

    this.notifySubscribers();
  }

  private invokeUnitySendMessage(
    target: SpellsourceUnityInstance,
    command: NormalizedUnityBridgeCommand
  ): void {
    target.SendMessage?.(
      "UnityWebComponentBridge",
      "ExecuteBridgeCommandJson",
      JSON.stringify(command)
    );
    this.dispatchedCount += 1;
  }

  private applyOutboundCommandToStage(command: NormalizedUnityBridgeCommand): void {
    switch (command.action) {
      case "set_authoring_mode": {
        if (isAuthoringMode(command.mode)) {
          this.activeMode = command.mode;
          this.stage.activeMode = command.mode;
        }
        if (typeof command.selectedCardId === "string") {
          this.stage.selectedCardId = command.selectedCardId;
        }
        if (typeof command.hierarchyJson === "string" && command.hierarchyJson.trim().length > 0) {
          const summary = parseVfxHierarchySummary(command.hierarchyJson);
          this.stage.vfx = {
            ...this.stage.vfx,
            hierarchyLoaded: true,
            effectCategory: summary.effectCategory,
            emitterNames: summary.emitterNames,
          };
        }
        break;
      }

      case "upsert_draft_cards": {
        if (typeof command.selectedCardId === "string") {
          this.stage.selectedCardId = command.selectedCardId;
        }
        if (Array.isArray(command.cards)) {
          const staged: StageEntitySummary[] = [];
          command.cards.forEach((rawCard, idx) => {
            if (!rawCard || typeof rawCard !== "object") return;
            const c = rawCard as Record<string, unknown>;
            let parsedDesc: Record<string, unknown> = c;
            if (typeof c.cardDescJson === "string") {
              try {
                parsedDesc = JSON.parse(c.cardDescJson) as Record<string, unknown>;
              } catch {
                parsedDesc = c;
              }
            } else if (c.cardDesc && typeof c.cardDesc === "object") {
              parsedDesc = c.cardDesc as Record<string, unknown>;
            }
            const entity = parseEntityRecord(
              {
                ...parsedDesc,
                id: c.cardId ?? parsedDesc.id ?? `draft_${idx}`,
              },
              idx,
              "HAND"
            );
            if (entity) staged.push(entity);
          });
          this.stage.stagedCards = staged;
        }
        break;
      }

      case "connect_authoring_match": {
        this.activeMode = "live_match";
        this.stage.activeMode = "live_match";
        const roomCode =
          typeof command.roomCode === "string" ? command.roomCode : undefined;
        const joinUrl =
          typeof command.joinUrl === "string"
            ? command.joinUrl
            : typeof command.inviteUrl === "string"
            ? command.inviteUrl
            : undefined;
        const matchTypeRaw =
          typeof command.matchType === "string" ? command.matchType.toUpperCase() : "";
        const matchKind: StageMatchConnectionSummary["matchKind"] =
          roomCode || joinUrl || matchTypeRaw === "PVP" || matchTypeRaw === "CONSTRUCTED_PVP"
            ? "CONSTRUCTED_PVP"
            : matchTypeRaw === "AI" || matchTypeRaw === "BOT"
            ? "AI_MATCH"
            : "AUTHORING_DRAFT";

        this.stage.match = {
          connecting: !this.matchConnected,
          connected: this.matchConnected,
          playerKey:
            typeof command.playerKey === "string" ? command.playerKey : undefined,
          hasPlayerSecret:
            typeof command.playerSecret === "string" &&
            command.playerSecret.length > 0,
          roomCode,
          joinUrl,
          matchKind,
        };
        break;
      }

      case "load_visual_snapshot": {
        this.activeMode = "board_preview";
        this.stage.activeMode = "board_preview";
        const snapshotObj =
          command.snapshot && typeof command.snapshot === "object"
            ? (command.snapshot as Record<string, unknown>)
            : command;
        this.applySceneEntitiesFromObject(snapshotObj);
        break;
      }

      case "render_scene_dom": {
        if (isAuthoringMode(command.mode)) {
          this.activeMode = command.mode;
          this.stage.activeMode = command.mode;
        } else if (this.activeMode === "card_preview") {
          this.activeMode = "board_preview";
          this.stage.activeMode = "board_preview";
        }
        const sceneObj =
          command.scene && typeof command.scene === "object"
            ? (command.scene as Record<string, unknown>)
            : command.dom && typeof command.dom === "object"
            ? (command.dom as Record<string, unknown>)
            : command;
        if (typeof sceneObj.title === "string") {
          this.stage.sceneDomTitle = sceneObj.title;
        }
        this.applySceneEntitiesFromObject(sceneObj);
        break;
      }

      case "clear_scene_dom": {
        this.stage.boardEntities = [];
        this.stage.sceneDomTitle = undefined;
        this.stage.sceneDomStep = 0;
        break;
      }

      case "step_scene_dom": {
        const delta =
          typeof command.steps === "number" && Number.isFinite(command.steps)
            ? Math.max(1, Math.round(command.steps))
            : 1;
        this.stage.sceneDomStep += delta;
        break;
      }

      case "load_hierarchy_json": {
        if (typeof command.hierarchyJson === "string") {
          const summary = parseVfxHierarchySummary(command.hierarchyJson);
          this.stage.vfx = {
            ...this.stage.vfx,
            hierarchyLoaded: true,
            effectCategory: summary.effectCategory,
            emitterNames: summary.emitterNames,
          };
        }
        break;
      }

      case "control_particles": {
        const rawAction =
          typeof command.playbackAction === "string"
            ? command.playbackAction.toLowerCase()
            : "simulate";
        const playbackAction: StageVfxSummary["playbackAction"] =
          rawAction === "play" ||
          rawAction === "restart" ||
          rawAction === "pause" ||
          rawAction === "stop" ||
          rawAction === "simulate"
            ? rawAction
            : "simulate";
        const simTime =
          typeof command.simulationTime === "number"
            ? command.simulationTime
            : typeof command.time === "number"
            ? command.time
            : this.stage.vfx.simulationTime;
        this.stage.vfx = {
          ...this.stage.vfx,
          playbackAction,
          simulationTime: simTime,
        };
        break;
      }

      default:
        break;
    }
  }

  private applySceneEntitiesFromObject(source: Record<string, unknown>): void {
    const rawEntities = Array.isArray(source.entities)
      ? source.entities
      : Array.isArray(source.minions)
      ? source.minions
      : Array.isArray(source.board)
      ? source.board
      : null;

    if (rawEntities) {
      this.stage.boardEntities = rawEntities
        .map((item, idx) => parseEntityRecord(item, idx, "BATTLEFIELD"))
        .filter((item): item is StageEntitySummary => item !== null);
    }

    if (source.friendlyHero && typeof source.friendlyHero === "object") {
      const fh = source.friendlyHero as Record<string, unknown>;
      this.stage.friendlyHero = {
        name: String(fh.name ?? this.stage.friendlyHero.name),
        hp: typeof fh.hp === "number" ? fh.hp : this.stage.friendlyHero.hp,
        armor: typeof fh.armor === "number" ? fh.armor : this.stage.friendlyHero.armor,
        mana: typeof fh.mana === "number" ? fh.mana : this.stage.friendlyHero.mana,
        maxMana: typeof fh.maxMana === "number" ? fh.maxMana : this.stage.friendlyHero.maxMana,
      };
    }

    if (source.opponentHero && typeof source.opponentHero === "object") {
      const oh = source.opponentHero as Record<string, unknown>;
      this.stage.opponentHero = {
        name: String(oh.name ?? this.stage.opponentHero.name),
        hp: typeof oh.hp === "number" ? oh.hp : this.stage.opponentHero.hp,
        armor: typeof oh.armor === "number" ? oh.armor : this.stage.opponentHero.armor,
        mana: typeof oh.mana === "number" ? oh.mana : this.stage.opponentHero.mana,
        maxMana: typeof oh.maxMana === "number" ? oh.maxMana : this.stage.opponentHero.maxMana,
      };
    }
  }

  private notifySubscribers(): void {
    const telemetry = this.getTelemetry();
    const stage = this.getStageState();
    for (const fn of Array.from(this.subscribers)) {
      try {
        fn(telemetry, stage);
      } catch {
        // Isolate subscriber callbacks
      }
    }
  }
}

let sharedUnityBridgeController: UnityBridgeController | null = null;

export function getSharedUnityBridgeController(): UnityBridgeController {
  if (!sharedUnityBridgeController) {
    sharedUnityBridgeController = new UnityBridgeController();
  }
  if (typeof window !== "undefined" && !window.__spellsourceNav) {
    const ctrl = sharedUnityBridgeController;
    window.__spellsourceNav = {
      snapshot: () => ctrl.navSnapshot(window),
      focus: (navId: string) => ctrl.navFocus(navId, window),
      move: (direction: UnityNavDirection) => ctrl.navMove(direction, window),
      submit: () => ctrl.navSubmit(window),
      cancel: () => ctrl.navCancel(window),
    };
  }
  return sharedUnityBridgeController;
}

export function resetSharedUnityBridgeController(): void {
  if (sharedUnityBridgeController) {
    sharedUnityBridgeController.detachFromWindow();
    sharedUnityBridgeController.reset();
    sharedUnityBridgeController = null;
  }
}

export function emitWebglCommandEvent(
  payload: Record<string, unknown> | Record<string, unknown>[],
  targetWindow?: Window
): boolean {
  const win = targetWindow ?? (typeof window !== "undefined" ? window : undefined);
  if (!win || typeof win.dispatchEvent !== "function") {
    return false;
  }
  const event = new CustomEvent(WEBGL_COMMAND_CUSTOM_EVENT, { detail: payload });
  return win.dispatchEvent(event);
}

export function inspectUnityGameState(targetWindow?: Window): UnityInternalGameState | null {
  return getSharedUnityBridgeController().inspectUnityGameState(targetWindow);
}

export function inspectUnitySessionAuth(targetWindow?: Window): UnitySessionAuthSnapshot | null {
  return getSharedUnityBridgeController().inspectUnitySessionAuth(targetWindow);
}

if (typeof window !== "undefined") {
  getSharedUnityBridgeController();
}
