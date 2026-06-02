import { importExtensionUsageCsv } from "./mosaicData";
import { ImportResult } from "./types";

export const PUBLISHED_EXTENSION_ID = "liblcimhakjjibgieimhfiocbfaodoac";
const PRODUCTION_ORIGINS = new Set([
  "https://offpeakadvisor.com",
  "https://www.offpeakadvisor.com"
]);
const EXTENSION_ID_OVERRIDE = import.meta.env.VITE_UTILITY_ENERGY_DOWNLOADER_EXTENSION_ID?.trim();

interface ChromeRuntime {
  sendMessage?: (
    extensionId: string,
    message: unknown,
    callback: (response: unknown) => void
  ) => void;
  lastError?: { message?: string };
}

declare global {
  interface Window {
    chrome?: {
      runtime?: ChromeRuntime;
    };
  }
}

interface BridgeResponse {
  ok?: boolean;
  format?: string;
  status?: string;
  rowCount?: number;
  file?: {
    name?: string;
    kind?: string;
    mimeType?: string;
    text?: string;
  };
  message?: string;
  error?: string;
}

export class ExtensionApprovalRequiredError extends Error {
  rowCount: number;

  constructor(message: string, rowCount = 0) {
    super(message);
    this.name = "ExtensionApprovalRequiredError";
    this.rowCount = rowCount;
  }
}

export function bridgeConfigured(): boolean {
  return extensionIdForDeployment() !== "";
}

export function extensionIdForDeployment(): string {
  if (EXTENSION_ID_OVERRIDE) return EXTENSION_ID_OVERRIDE;
  return PRODUCTION_ORIGINS.has(browserOrigin()) ? PUBLISHED_EXTENSION_ID : "";
}

export function createExtensionImportRequestId(): string {
  return window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export async function requestCsvFromExtension(requestId = createExtensionImportRequestId()): Promise<ImportResult> {
  const runtime = window.chrome?.runtime;
  const sendMessage = runtime?.sendMessage;
  const extensionId = extensionIdForDeployment();
  if (!sendMessage || !extensionId) {
    throw new Error("The extension bridge is not configured for this deployment.");
  }

  const response = await new Promise<BridgeResponse>((resolve, reject) => {
    sendMessage(
      extensionId,
      { type: "ENERGY_USAGE_EXPORT_FOR_TOU_ANALYZER", format: "usage-csv-v2", requestId },
      value => {
        const error = runtime.lastError?.message;
        if (error) {
          reject(new Error(error));
        } else {
          resolve((value ?? {}) as BridgeResponse);
        }
      }
    );
  });

  if (!response.ok && response.status === "approval_required") {
    throw new ExtensionApprovalRequiredError(
      response.message || "Approve sharing in the Utility Energy Downloader extension.",
      Number(response.rowCount || 0)
    );
  }

  if (!response.ok || response.format !== "usage-csv-v2" || response.file?.kind !== "csv" || !response.file.text) {
    throw new Error(response.message || response.error || "The extension did not share a CSV usage file.");
  }

  return importExtensionUsageCsv(
    response.file.text,
    response.file.name || "energy-usage-extension.csv",
    response.file.mimeType || "text/csv"
  );
}

function browserOrigin(): string {
  return typeof window === "undefined" ? "" : window.location.origin;
}
