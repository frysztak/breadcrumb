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

type StorageValues = Record<string, unknown>;

type PromiseStorageArea = {
  get(keys: string[]): Promise<StorageValues>;
  set(values: StorageValues): Promise<void>;
};

type CallbackStorageArea = {
  get(keys: string[], callback: (values: StorageValues) => void): void;
  set(values: StorageValues, callback: () => void): void;
};

type BrowserExtensionApi = {
  storage?: { local?: PromiseStorageArea };
  runtime?: { id?: string };
};

type ChromeExtensionApi = {
  storage?: { local?: CallbackStorageArea };
  runtime?: { id?: string; lastError?: { message?: string } };
};

type ExtensionGlobals = {
  browser?: BrowserExtensionApi;
  chrome?: ChromeExtensionApi;
};

type StorageApi =
  | { kind: "browser"; api: BrowserExtensionApi; area: PromiseStorageArea }
  | { kind: "chrome"; api: ChromeExtensionApi; area: CallbackStorageArea };

export class ExtensionStorageError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ExtensionStorageError";
  }
}

function extensionGlobals(): ExtensionGlobals {
  return globalThis as unknown as ExtensionGlobals;
}

function extensionApi():
  | { kind: "browser"; api: BrowserExtensionApi }
  | { kind: "chrome"; api: ChromeExtensionApi }
  | undefined {
  const globals = extensionGlobals();
  if (globals.browser?.storage?.local !== undefined) {
    return { kind: "browser", api: globals.browser };
  }
  if (globals.chrome?.storage?.local !== undefined) {
    return { kind: "chrome", api: globals.chrome };
  }
  if (globals.browser !== undefined) {
    return { kind: "browser", api: globals.browser };
  }
  if (globals.chrome !== undefined) {
    return { kind: "chrome", api: globals.chrome };
  }
  return undefined;
}

function unavailableError(): ExtensionStorageError {
  const current = extensionApi();
  if (current?.api.runtime?.id === undefined) {
    return new ExtensionStorageError(
      "This page is not running as an installed extension. Load the built extension from your browser's extension manager, then reopen Settings.",
    );
  }
  return new ExtensionStorageError(
    "The browser could not access extension storage. Reload the extension and try again.",
  );
}

function storageApi(): StorageApi {
  const current = extensionApi();
  if (current?.kind === "browser" && current.api.storage?.local !== undefined) {
    return {
      kind: "browser",
      api: current.api,
      area: current.api.storage.local,
    };
  }
  if (current?.kind === "chrome" && current.api.storage?.local !== undefined) {
    return {
      kind: "chrome",
      api: current.api,
      area: current.api.storage.local,
    };
  }
  throw unavailableError();
}

function chromeLastError(api: ChromeExtensionApi): Error | undefined {
  const message = api.runtime?.lastError?.message;
  return message === undefined ? undefined : new Error(message);
}

async function getStorage(keys: string[]): Promise<StorageValues> {
  const current = storageApi();
  try {
    if (current.kind === "browser") return await current.area.get(keys);

    return await new Promise<StorageValues>((resolve, reject) => {
      current.area.get(keys, (values) => {
        const error = chromeLastError(current.api);
        if (error !== undefined) {
          reject(error);
          return;
        }
        resolve(values);
      });
    });
  } catch (error) {
    if (error instanceof ExtensionStorageError) throw error;
    throw new ExtensionStorageError(
      "The browser could not read extension storage. Reload the extension and try again.",
      { cause: error },
    );
  }
}

async function setStorage(values: StorageValues): Promise<void> {
  const current = storageApi();
  try {
    if (current.kind === "browser") {
      await current.area.set(values);
      return;
    }

    await new Promise<void>((resolve, reject) => {
      current.area.set(values, () => {
        const error = chromeLastError(current.api);
        if (error !== undefined) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  } catch (error) {
    if (error instanceof ExtensionStorageError) throw error;
    throw new ExtensionStorageError(
      "The browser could not write extension storage. Reload the extension and try again.",
      { cause: error },
    );
  }
}

export function storageErrorMessage(error: unknown): string {
  if (error instanceof ExtensionStorageError) return error.message;
  return "The browser could not access extension storage. Reload the extension and try again.";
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
  const values: StorageValues = {};
  if (updates.baseUrl !== undefined)
    values[STORAGE_KEYS.baseUrl] = updates.baseUrl;
  if (updates.token !== undefined) values[STORAGE_KEYS.token] = updates.token;
  if (updates.translate !== undefined) {
    values[STORAGE_KEYS.translate] = updates.translate;
  }
  await setStorage(values);
}
