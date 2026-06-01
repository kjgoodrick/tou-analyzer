import { afterEach, describe, expect, it, vi } from "vitest";

const EXTENSION_ENV = "VITE_UTILITY_ENERGY_DOWNLOADER_EXTENSION_ID";

async function loadBridge(extensionId?: string) {
  vi.resetModules();
  if (extensionId !== undefined) {
    vi.stubEnv(EXTENSION_ENV, extensionId);
  }
  return import("../src/extensionBridge");
}

describe("extension bridge deployment guard", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("enables the bridge when the extension ID is configured", async () => {
    const bridge = await loadBridge("configured-extension-id");

    expect(bridge.bridgeConfigured()).toBe(true);
    expect(bridge.extensionIdForDeployment()).toBe("configured-extension-id");
  });

  it("keeps the bridge disabled when the extension ID is absent", async () => {
    const bridge = await loadBridge("");

    expect(bridge.bridgeConfigured()).toBe(false);
  });

  it("uses the published extension ID on the production origin", async () => {
    vi.stubGlobal("window", { location: { origin: "https://offpeakadvisor.com" } });
    const bridge = await loadBridge();

    expect(bridge.bridgeConfigured()).toBe(true);
    expect(bridge.extensionIdForDeployment()).toBe("liblcimhakjjibgieimhfiocbfaodoac");
  });

  it("uses the published extension ID on the canonical www production origin", async () => {
    vi.stubGlobal("window", { location: { origin: "https://www.offpeakadvisor.com" } });
    const bridge = await loadBridge();

    expect(bridge.bridgeConfigured()).toBe(true);
    expect(bridge.extensionIdForDeployment()).toBe("liblcimhakjjibgieimhfiocbfaodoac");
  });

  it("does not use the published extension ID on preview or local origins", async () => {
    vi.stubGlobal("window", { location: { origin: "https://preview.offpeakadvisor.workers.dev" } });
    const bridge = await loadBridge();

    expect(bridge.bridgeConfigured()).toBe(false);
    expect(bridge.extensionIdForDeployment()).toBe("");
  });
});
