import "./styles.css";

import { createApiClient, testConnection } from "./api.js";
import { ensureHostPermission, removeHostPermission } from "./permissions.js";
import { loadSettings, saveSettings } from "./storage.js";
import { hostPermissionPattern, normalizeInstanceBaseUrl } from "./url.js";

function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) throw new Error("options markup is incomplete");
  return element;
}

const form = requiredElement<HTMLFormElement>("#settings-form");
const baseUrlElement = requiredElement<HTMLInputElement>("#base-url");
const tokenElement = requiredElement<HTMLInputElement>("#api-token");
const testElement = requiredElement<HTMLButtonElement>("#test-connection");
const statusElement = requiredElement<HTMLElement>("#status");

function setStatus(
  message: string,
  kind: "plain" | "error" | "success" = "plain",
) {
  statusElement.textContent = message;
  statusElement.className = `status${kind === "plain" ? "" : ` ${kind}`}`;
}

function readForm(): { baseUrl: string; token: string } {
  const token = tokenElement.value;
  if (token.length === 0) {
    throw new Error("Enter an API token.");
  }
  // Keep the token byte-for-byte as entered. It is opaque and must not be
  // trimmed or otherwise normalised before storage or authentication.
  return {
    baseUrl: normalizeInstanceBaseUrl(baseUrlElement.value),
    token,
  };
}

async function withConnectionPermission(baseUrl: string): Promise<void> {
  try {
    await ensureHostPermission(baseUrl);
  } catch {
    throw new Error(
      "Allow host access for this Breadcrumb instance to continue.",
    );
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void saveForm();
});

testElement.addEventListener("click", () => {
  void runConnectionTest();
});

async function saveForm(): Promise<void> {
  let values: { baseUrl: string; token: string };
  try {
    values = readForm();
  } catch (error) {
    setStatus(
      error instanceof Error
        ? error.message
        : "Enter a valid instance URL and API token.",
      "error",
    );
    return;
  }

  testElement.disabled = true;
  setStatus("Requesting access and saving settings…");
  try {
    // Request before any storage await so Chromium still considers this a
    // direct response to the Save button gesture.
    await withConnectionPermission(values.baseUrl);
    const previous = await loadSettings();
    await saveSettings(values);

    if (
      previous.baseUrl !== "" &&
      hostPermissionPattern(previous.baseUrl) !==
        hostPermissionPattern(values.baseUrl)
    ) {
      await removeHostPermission(previous.baseUrl);
    }
    setStatus("Settings saved. The token is stored locally.", "success");
  } catch (error) {
    setStatus(
      error instanceof Error ? error.message : "Could not save settings.",
      "error",
    );
  } finally {
    testElement.disabled = false;
  }
}

async function runConnectionTest(): Promise<void> {
  let values: { baseUrl: string; token: string };
  try {
    values = readForm();
  } catch (error) {
    setStatus(
      error instanceof Error
        ? error.message
        : "Enter a valid instance URL and API token.",
      "error",
    );
    return;
  }

  testElement.disabled = true;
  setStatus("Testing connection…");
  try {
    await withConnectionPermission(values.baseUrl);
    const result = await testConnection(createApiClient(values));
    if (result.ok) {
      setStatus(
        `Connected as ${result.displayName} (${result.email}).`,
        "success",
      );
    } else {
      setStatus(result.message, "error");
    }
  } catch (error) {
    setStatus(
      error instanceof Error
        ? error.message
        : "Could not test this connection.",
      "error",
    );
  } finally {
    testElement.disabled = false;
  }
}

async function init(): Promise<void> {
  try {
    const settings = await loadSettings();
    baseUrlElement.value = settings.baseUrl;
    tokenElement.value = settings.token;
  } catch {
    setStatus("Extension storage is unavailable.", "error");
  }
}

void init();
