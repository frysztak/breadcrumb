import { createIcons, Settings } from "lucide";

import "./styles.css";

import { captureErrorMessage, createApiClient } from "./api.js";
import { loadSettings, saveSettings, storageErrorMessage } from "./storage.js";
import { instancePath, isCapturableUrl } from "./url.js";

function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) throw new Error("popup markup is incomplete");
  return element;
}

const titleElement = requiredElement<HTMLElement>("#tab-title");
const urlElement = requiredElement<HTMLAnchorElement>("#tab-url");
const translateElement = requiredElement<HTMLInputElement>("#translate");
const saveElement = requiredElement<HTMLButtonElement>("#save");
const statusElement = requiredElement<HTMLElement>("#status");
const resultElement = requiredElement<HTMLElement>("#result");
const inboxLinkElement = requiredElement<HTMLAnchorElement>("#inbox-link");
const optionsElement = requiredElement<HTMLButtonElement>("#open-options");

createIcons({ icons: { Settings } });

let activeTabUrl: string | null = null;
let configured = false;

function setStatus(
  message: string,
  kind: "plain" | "error" | "success" = "plain",
) {
  statusElement.textContent = message;
  statusElement.className = `status${kind === "plain" ? "" : ` ${kind}`}`;
}

function queryActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime.lastError != null) {
        reject(new Error("active tab could not be read"));
        return;
      }
      resolve(tabs[0]);
    });
  });
}

function renderTab(tab: chrome.tabs.Tab | undefined): void {
  const tabTitle = tab?.title?.trim() || "Untitled page";
  const tabUrl = tab?.url ?? "";
  titleElement.textContent = tabTitle;
  activeTabUrl = isCapturableUrl(tabUrl) ? tabUrl : null;

  if (tabUrl !== "") {
    urlElement.hidden = false;
    urlElement.href = tabUrl;
    urlElement.textContent = tabUrl;
  } else {
    urlElement.hidden = true;
    urlElement.removeAttribute("href");
    urlElement.textContent = "";
  }

  if (activeTabUrl === null) {
    setStatus("This page cannot be captured. Open an http(s) page.", "error");
  }
}

async function saveCurrentPage(): Promise<void> {
  if (!configured || activeTabUrl === null) {
    setStatus("Open an http(s) page and finish setup in Settings.", "error");
    return;
  }

  saveElement.disabled = true;
  resultElement.hidden = true;
  setStatus("Saving…");

  try {
    const settings = await loadSettings();
    if (settings.baseUrl === "" || settings.token === "") {
      configured = false;
      setStatus("Finish setup in Settings before saving.", "error");
      return;
    }

    const client = createApiClient(settings);
    await client.capture.fromUrl.mutate({
      url: activeTabUrl,
      translate: translateElement.checked,
    });
    await saveSettings({ translate: translateElement.checked });

    inboxLinkElement.href = instancePath(settings.baseUrl, "inbox");
    resultElement.hidden = false;
    setStatus("Saved to your Breadcrumb inbox.", "success");
  } catch (error) {
    setStatus(captureErrorMessage(error), "error");
  } finally {
    saveElement.disabled = false;
  }
}

optionsElement.addEventListener("click", () => {
  void chrome.runtime.openOptionsPage().catch(() => {
    setStatus(
      "Could not open Settings. Open it from the extension menu.",
      "error",
    );
  });
});
translateElement.addEventListener("change", () => {
  void saveSettings({ translate: translateElement.checked }).catch(() => {
    setStatus("Could not save the translate preference.", "error");
  });
});
saveElement.addEventListener("click", () => {
  void saveCurrentPage();
});

async function init(): Promise<void> {
  try {
    renderTab(await queryActiveTab());
  } catch {
    titleElement.textContent = "Current tab unavailable";
    setStatus("Could not read the active tab.", "error");
  }

  try {
    const settings = await loadSettings();
    configured = settings.baseUrl !== "" && settings.token !== "";
    translateElement.checked = settings.translate;

    if (!configured) {
      saveElement.disabled = true;
      setStatus("Open Settings to connect this extension.");
      return;
    }

    saveElement.disabled = activeTabUrl === null;
    if (!settings.hasTranslatePreference) {
      // The server is the source of the web capture default. Fall back to the
      // product default if the instance is temporarily unavailable.
      try {
        const user = await createApiClient(settings).auth.me.query();
        if (user !== null) translateElement.checked = user.defaultTranslate;
      } catch {
        // Saving remains available; the server still applies the explicit
        // toggle sent below.
      }
    }
  } catch (error) {
    configured = false;
    saveElement.disabled = true;
    setStatus(storageErrorMessage(error), "error");
  }
}

void init();
