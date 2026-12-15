import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ThreadAssistantMessagePart } from "@assistant-ui/react";

jest.mock("@assistant-ui/react", () => ({
  useAuiState: () => undefined,
}));

import { StepsView } from "../../components/authoring/ThinkingSteps";
import AuthoringMultimediaCard from "../../components/authoring/AuthoringMultimediaCard";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

const HISTORICAL_MASTRA_ERROR_JSON = JSON.stringify({
  name: "Error",
  message: "fetch failed",
  id: "TOOL_EXECUTION_FAILED",
  domain: "TOOL",
  category: "USER",
  details: {
    errorMessage: "[Tool:inspect_comfy] - fetch failed",
    argsJson: "{}",
    model: "gpt-5.4",
  },
  cause: {
    name: "ConnectTimeoutError",
    code: "UND_ERR_CONNECT_TIMEOUT",
    message:
      "Connect Timeout Error (attempted address: art-access.spellsource.svc.cluster.local:8188, timeout: 10000ms)",
  },
});

describe("Friendly Chat UI display for serialized tool errors", () => {
  test("ThinkingSteps StepsView renders clean human-readable error instead of raw JSON for historical failed tool calls", () => {
    const part = {
      type: "tool-call",
      toolCallId: "tc-1",
      toolName: "inspect_comfy",
      args: {},
      argsText: "{}",
      isError: true,
      result: { error: HISTORICAL_MASTRA_ERROR_JSON },
    } as unknown as ThreadAssistantMessagePart;

    const { container, unmount } = mount(<StepsView parts={[part]} timings={[{}]} live={false} />);
    try {
      const btn = container.querySelector("button")!;
      act(() => {
        btn.click();
      });
      expect(container.textContent).toContain("couldn't connect to the art service");
      expect(container.textContent).not.toContain("TOOL_EXECUTION_FAILED");
      expect(container.textContent).not.toContain("svc.cluster.local");
    } finally {
      unmount();
    }
  });

  test("AuthoringMultimediaCard renders clean human-readable error for art, game, and general tool failures", () => {
    const first = mount(
      <AuthoringMultimediaCard
        toolName="generate_card_art_variations"
        toolCallId="tc-art-err"
        result={{ error: HISTORICAL_MASTRA_ERROR_JSON }}
        status={{ type: "error" }}
      />
    );
    try {
      const alert = first.container.querySelector('[role="alert"]')!;
      expect(alert.textContent).toBe("Workshop couldn't connect to the art service. Please try again shortly.");
      expect(alert.textContent).not.toContain("svc.cluster.local");
      expect(alert.textContent).not.toContain("TOOL_EXECUTION_FAILED");
    } finally {
      first.unmount();
    }

    const second = mount(
      <AuthoringMultimediaCard
        toolName="upsert_cards"
        toolCallId="tc-card-err"
        result={{ error: HISTORICAL_MASTRA_ERROR_JSON }}
        status={{ type: "error" }}
      />
    );
    try {
      const cardAlert = second.container.querySelector('[role="alert"]')!;
      expect(cardAlert.textContent).not.toContain("svc.cluster.local");
      expect(cardAlert.textContent).not.toContain("TOOL_EXECUTION_FAILED");
    } finally {
      second.unmount();
    }

    const third = mount(
      <AuthoringMultimediaCard
        toolName="manage_game_session"
        toolCallId="tc-game-err"
        result={{ error: HISTORICAL_MASTRA_ERROR_JSON }}
        status={{ type: "error" }}
      />
    );
    try {
      const gameAlert = third.container.querySelector('[role="alert"]')!;
      expect(gameAlert.textContent).not.toContain("svc.cluster.local");
      expect(gameAlert.textContent).not.toContain("TOOL_EXECUTION_FAILED");
    } finally {
      third.unmount();
    }
  });
});
