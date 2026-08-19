export interface ExtensionSettings {
  baseUrl: string;
  token: string;
  translate: boolean;
  /** False until the user has changed or saved the popup preference. */
  hasTranslatePreference: boolean;
}

const STORAGE_KEYS = {
  baseUrl: "instanceBaseUrl",
  token: "apiToken",
  translate: "translate",
} as const;

function getStorage(keys: string[]): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (values) => {
      if (chrome.runtime.lastError !== undefined) {
        reject(new Error("extension storage is unavailable"));
        return;
      }
      resolve(values as Record<string, unknown>);
    });
  });
}

function setStorage(values: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(values, () => {
      if (chrome.runtime.lastError !== undefined) {
        reject(new Error("extension storage is unavailable"));
        return;
      }
      resolve();
    });
  });
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const values = await getStorage(Object.values(STORAGE_KEYS));
  const storedBaseUrl = values[STORAGE_KEYS.baseUrl];
  const storedToken = values[STORAGE_KEYS.token];
  const storedTranslate = values[STORAGE_KEYS.translate];

  return {
    baseUrl: typeof storedBaseUrl === "string" ? storedBaseUrl : "",
    token: typeof storedToken === "string" ? storedToken : "",
    translate: typeof storedTranslate === "boolean" ? storedTranslate : true,
    hasTranslatePreference: typeof storedTranslate === "boolean",
  };
}

export async function saveSettings(
  updates: Partial<Pick<ExtensionSettings, "baseUrl" | "token" | "translate">>,
): Promise<void> {
  const values: Record<string, unknown> = {};
  if (updates.baseUrl !== undefined)
    values[STORAGE_KEYS.baseUrl] = updates.baseUrl;
  if (updates.token !== undefined) values[STORAGE_KEYS.token] = updates.token;
  if (updates.translate !== undefined) {
    values[STORAGE_KEYS.translate] = updates.translate;
  }
  await setStorage(values);
}
