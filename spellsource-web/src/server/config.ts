import {
  defaultPublicBaseUrl,
  normalizeGaMeasurementId,
  resolvePublicGraphqlHost,
} from "../lib/public-config";

export function assertServerOnlyBundle(
  win: unknown = typeof window !== "undefined" ? window : undefined,
  isNodeTestRuntime = typeof process !== "undefined" &&
    Boolean(process.versions?.node && process.env.JEST_WORKER_ID)
): void {
  if (win !== undefined && !isNodeTestRuntime) {
    throw new Error("spellsource-web/src/server/config.ts cannot be imported in browser bundles");
  }
}

assertServerOnlyBundle();

export const DEFAULT_AUTHORING_SANDBOX_NAMESPACE = "spellsource-users";
export const DEFAULT_AUTHORING_SANDBOX_TEMPLATE = "spellsource-authoring-sandbox-workspace";
export const DEFAULT_AUTHORING_ENGINE_SOURCE_URL =
  "http://spellsource-authoring-source.appmana.svc.cluster.local:8080";
export const DEFAULT_HAND_CARD_RENDERER_URL = "http://hand-renderer:8096";
export const DEFAULT_WORKSHOP_OTLP_ENDPOINT =
  "http://otlp-collector.monitoring.svc.cluster.local:4318/v1/traces";
export const DEFAULT_WORKSHOP_MATCH_TRACE_URL =
  "http://workshop-match-reader.monitoring.svc.cluster.local:8080";

const RESERVED_SYSTEM_NAMESPACES = new Set([
  "default",
  "kube-system",
  "kube-public",
  "kube-node-lease",
  "spellsource",
  "appmana",
  "flux-system",
  "agent-sandbox-system",
]);

export type ComfyAuthMode = "forward" | "exchange";

export interface ServerConfig {
  inKubernetesCluster: boolean;
  isProduction: boolean;
  isTestRuntime: boolean;
  serverPort: string;
  baseUrl: string;
  publicBaseUrl: string;
  gaMeasurementId: string | null;
  graphqlHost: string;
  auth: {
    keycloakUrl: string;
    clientId: string;
    clientSecret: string;
    realm: string;
    issuer: string;
    sessionSecret: string | undefined;
    requireGraphql: boolean;
    allowInsecureDevAuth: boolean;
  };
  redis: {
    redisUri: string;
    configuredUri: string;
    artRedisUri: string;
    enabled: boolean;
    chatRegistryEnabled: boolean;
  };
  s3: {
    art: {
      endpointUrl: string | undefined;
      bucket: string;
      region: string;
      accessKeyId: string;
      secretAccessKey: string;
      isConfigured: boolean;
    };
    authoringFiles: {
      endpointUrl: string | undefined;
      bucket: string;
      region: string;
    };
  };
  comfy: {
    url: string;
    authMode: ComfyAuthMode;
    authModeConfigured: boolean;
  };
  authoring: {
    models: {
      modelsJson: string;
      defaultOpenAiModel: string;
      openAiApiKey: string | undefined;
    };
    engineSource: {
      url: string;
      commit: string | undefined;
    };
    sandbox: {
      namespace: string;
      template: string;
      javaWorkspaceTemplate: string | null;
      javaWorkspaceImageVolume: string | null;
      requireKubernetes: boolean;
      k8sApi: {
        url: string | undefined;
        caCertPath: string;
        bearerToken: string | undefined;
        serviceHost: string | undefined;
        servicePort: string;
      };
      kubeconfigPath: string | undefined;
      localUnixSocketPath: string;
    };
    handCardRendererUrl: string;
    spellsourceServerHttpUrl: string | undefined;
    billing: {
      lagoApiUrl: string | undefined;
      lagoApiKey: string | undefined;
    };
    mcpCli: {
      userSub: string;
      accessToken: string;
      projectId: string | undefined;
    };
    telemetry: {
      serviceName: string;
      otlpTracesEndpoint: string | undefined;
      workshopOtlpEndpoint: string;
      workshopOtlpConfigured: boolean;
      workshopMatchTraceUrl: string;
    };
  };
}

export function resolveAuthoringSandboxNamespace(
  env: Record<string, string | undefined> = process.env
): string {
  const name = env.AUTHORING_SANDBOX_NAMESPACE?.trim() || DEFAULT_AUTHORING_SANDBOX_NAMESPACE;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) {
    throw new Error("Authoring sandbox namespace must be a valid DNS label.");
  }
  if (RESERVED_SYSTEM_NAMESPACES.has(name)) {
    throw new Error(`Refusing to run authoring sandboxes in reserved namespace ${name}.`);
  }
  return name;
}

export function resolveAuthoringSandboxTemplate(
  env: Record<string, string | undefined> = process.env
): string {
  const configured = env.AUTHORING_SANDBOX_TEMPLATE?.trim();
  if (
    configured &&
    !["spellsource-authoring-sandbox", "spellsource-authoring-sandbox-files"].includes(configured)
  ) {
    return configured;
  }
  const javaTemplate = env.AUTHORING_JAVA_WORKSPACE_TEMPLATE?.trim();
  const javaImageVolume = env.JAVA_WORKSPACE_IMAGE_VOLUME?.trim();
  if (javaTemplate && javaImageVolume) {
    return javaTemplate;
  }
  return DEFAULT_AUTHORING_SANDBOX_TEMPLATE;
}

export function resolveOtlpTracesEndpoint(
  env: Record<string, string | undefined> = process.env
): string | undefined {
  const explicitTraces = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
  if (explicitTraces) {
    return explicitTraces;
  }
  const baseEndpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!baseEndpoint) {
    return undefined;
  }
  const trimmed = baseEndpoint.replace(/\/+$/, "");
  return trimmed.endsWith("/v1/traces") ? trimmed : `${trimmed}/v1/traces`;
}

export function parseComfyAuthMode(raw: string | undefined): ComfyAuthMode {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed === "forward") {
    return "forward";
  }
  if (trimmed === "exchange") {
    return "exchange";
  }
  throw new Error(`Invalid COMFY_AUTH_MODE "${trimmed}"; expected "forward" or "exchange".`);
}

export function getServerConfig(
  env: Record<string, string | undefined> = process.env
): ServerConfig {
  if (env.NEXT_PUBLIC_OPENAI_API_KEY?.trim()) {
    throw new Error(
      "SECURITY VIOLATION: NEXT_PUBLIC_OPENAI_API_KEY must NEVER be set. " +
        "Mount OPENAI_API_KEY exclusively server-side from Secret/spellsource-llm-credentials."
    );
  }

  const inKubernetesCluster = Boolean(env.KUBERNETES_SERVICE_HOST?.trim());
  const isTestRuntime = Boolean(env.JEST_WORKER_ID?.trim());
  const isProduction = env.NODE_ENV === "production";
  const serverPort = env.PORT?.trim() || "3000";
  const baseUrl = env.BASE_URL?.trim() || env.NEXTAUTH_URL?.trim() || "http://localhost:3000";
  const publicBaseUrl = env.BASE_URL?.trim() || defaultPublicBaseUrl;
  const graphqlHost = env.GRAPHQL_HOST?.trim() || resolvePublicGraphqlHost(env);

  const keycloakPort = Number.parseInt(env.KEYCLOAK_PORT || "8080", 10);
  const keycloakUrl = (
    env.KEYCLOAK_URL?.trim() ||
    `http://localhost:${Number.isFinite(keycloakPort) ? keycloakPort : 8080}`
  ).replace(/\/+$/, "");
  const clientId = env.KEYCLOAK_CLIENT_ID?.trim() || "spellsource";
  const clientSecret = env.KEYCLOAK_CLIENT_SECRET ?? "clientsecret";
  const realm = env.KEYCLOAK_REALM?.trim() || "hiddenswitch";
  const issuer = `${keycloakUrl}/realms/${realm}`;
  const requireGraphql = env.AUTHORING_REQUIRE_GRAPHQL === "true" || inKubernetesCluster;
  const allowInsecureDevAuth =
    env.AUTHORING_ALLOW_INSECURE_DEV_AUTH === "true" && !requireGraphql && !isProduction;

  const testRedisUrl = env.TEST_REDIS_URL?.trim() || "";
  const configuredRedisUri = (testRedisUrl || env.REDIS_URI || env.REDIS_URL || "").trim();
  const redisUri = configuredRedisUri || "redis://localhost:6379";
  const artRedisUri = (
    env.SPELLSOURCE_ART_REDIS_URL ||
    testRedisUrl ||
    env.REDIS_URI ||
    env.REDIS_URL ||
    ""
  ).trim();
  const redisEnabled = isTestRuntime ? Boolean(testRedisUrl) : true;
  const chatRegistryEnabled = isTestRuntime
    ? Boolean(testRedisUrl)
    : Boolean((env.REDIS_URI || env.REDIS_URL || "").trim());

  const artEndpointUrl = (env.S3_ENDPOINT_URL || env.AWS_ENDPOINT_URL || "").trim() || undefined;
  const artBucket = (env.S3_ART_BUCKET || env.AWS_BUCKET_NAME || "spellsource-art").trim();
  const artRegion = (env.AWS_REGION || env.AWS_DEFAULT_REGION || "us-east-1").trim();

  const javaWorkspaceImageVolume = env.JAVA_WORKSPACE_IMAGE_VOLUME?.trim() || null;
  const javaWorkspaceTemplate = env.AUTHORING_JAVA_WORKSPACE_TEMPLATE?.trim() || null;

  return {
    inKubernetesCluster,
    isProduction,
    isTestRuntime,
    serverPort,
    baseUrl,
    publicBaseUrl,
    gaMeasurementId: normalizeGaMeasurementId(
      env.GA_MEASUREMENT_ID || env.NEXT_PUBLIC_GA_MEASUREMENT_ID
    ),
    graphqlHost,
    auth: {
      keycloakUrl,
      clientId,
      clientSecret,
      realm,
      issuer,
      sessionSecret: env.NEXTAUTH_SECRET?.trim() || undefined,
      requireGraphql,
      allowInsecureDevAuth,
    },
    redis: {
      redisUri,
      configuredUri: configuredRedisUri,
      artRedisUri,
      enabled: redisEnabled,
      chatRegistryEnabled,
    },
    s3: {
      art: {
        endpointUrl: artEndpointUrl,
        bucket: artBucket,
        region: artRegion,
        accessKeyId: env.AWS_ACCESS_KEY_ID ?? "",
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY ?? "",
        isConfigured: Boolean((env.S3_ENDPOINT_URL || env.AWS_ENDPOINT_URL || env.S3_ART_BUCKET || "").trim()),
      },
      authoringFiles: {
        endpointUrl: env.AUTHORING_FILES_ENDPOINT?.trim() || undefined,
        bucket: env.AUTHORING_FILES_BUCKET?.trim() || "spellsource-authoring-files",
        region: (env.AWS_REGION || "us-east-1").trim(),
      },
    },
    comfy: {
      url: (env.COMFY_URL?.trim() || "http://127.0.0.1:8188").replace(/\/+$/, ""),
      authMode: parseComfyAuthMode(env.COMFY_AUTH_MODE),
      authModeConfigured: Boolean(env.COMFY_AUTH_MODE?.trim()),
    },
    authoring: {
      models: {
        modelsJson: env.AUTHORING_MODELS_JSON?.trim() || "",
        defaultOpenAiModel: env.AUTHORING_OPENAI_MODEL?.trim() || "gpt-6.2-sol",
        openAiApiKey: env.OPENAI_API_KEY?.trim() || undefined,
      },
      engineSource: {
        url: env.AUTHORING_SOURCE_URL?.trim() || DEFAULT_AUTHORING_ENGINE_SOURCE_URL,
        commit: env.AUTHORING_ENGINE_COMMIT?.trim() || undefined,
      },
      sandbox: {
        namespace: resolveAuthoringSandboxNamespace(env),
        template: resolveAuthoringSandboxTemplate(env),
        javaWorkspaceTemplate,
        javaWorkspaceImageVolume,
        requireKubernetes: env.AUTHORING_REQUIRE_K8S_SANDBOX === "true",
        k8sApi: {
          url: env.K8S_API_SERVER_URL?.trim() || undefined,
          caCertPath:
            env.K8S_CA_CERT_PATH?.trim() ||
            "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
          bearerToken: env.K8S_CONTROLLER_BEARER_TOKEN,
          serviceHost: env.KUBERNETES_SERVICE_HOST?.trim() || undefined,
          servicePort: env.KUBERNETES_SERVICE_PORT?.trim() || "443",
        },
        kubeconfigPath: env.MASTRA_K8S_KUBECONFIG_PATH?.trim() || undefined,
        localUnixSocketPath: (
          env.SPELLSOURCE_SANDBOX_SOCK ||
          env.SANDBOX_SOCKET_PATH ||
          env.AUTHORING_SANDBOX_UNIX_SOCKET ||
          ""
        ).trim(),
      },
      handCardRendererUrl: env.HAND_CARD_RENDERER_URL?.trim() || DEFAULT_HAND_CARD_RENDERER_URL,
      spellsourceServerHttpUrl: env.SPELLSOURCE_SERVER_HTTP_URL?.trim() || undefined,
      billing: {
        lagoApiUrl: env.LAGO_API_URL?.trim() || undefined,
        lagoApiKey: env.LAGO_API_KEY?.trim() || undefined,
      },
      mcpCli: {
        userSub: env.SPELLSOURCE_USER_SUB?.trim() || "mcp-local-designer",
        accessToken: env.SPELLSOURCE_ACCESS_TOKEN?.trim() || "",
        projectId: env.SPELLSOURCE_PROJECT_ID?.trim() || undefined,
      },
      telemetry: {
        serviceName: env.OTEL_SERVICE_NAME?.trim() || "spellsource-web",
        otlpTracesEndpoint: resolveOtlpTracesEndpoint(env),
        workshopOtlpEndpoint: env.WORKSHOP_OTLP_ENDPOINT?.trim() || DEFAULT_WORKSHOP_OTLP_ENDPOINT,
        workshopOtlpConfigured: Boolean(env.WORKSHOP_OTLP_ENDPOINT?.trim()),
        workshopMatchTraceUrl:
          env.WORKSHOP_MATCH_TRACE_URL?.trim() || DEFAULT_WORKSHOP_MATCH_TRACE_URL,
      },
    },
  };
}
