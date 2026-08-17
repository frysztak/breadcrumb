import OpenAI from "openai";

import { config } from "../config.js";
import { AppError } from "../errors.js";
import { OpenAIProvider, type AiProvider } from "./provider.js";

export type AiTask = "extraction" | "vision" | "cheap" | "translate";

type ModelConfigKey = "MODEL_EXTRACTION" | "MODEL_VISION" | "MODEL_CHEAP";

const CONFIG_KEY_BY_TASK: Record<AiTask, ModelConfigKey> = {
  extraction: "MODEL_EXTRACTION",
  vision: "MODEL_VISION",
  cheap: "MODEL_CHEAP",
  // Translation is a full-quality pipeline call (translate step, 2dn.5) — the
  // extraction-class model, with no separate config knob.
  translate: "MODEL_EXTRACTION",
};

export function modelFor(task: AiTask): string {
  const key = CONFIG_KEY_BY_TASK[task];
  const model = config[key];
  if (model === undefined) {
    throw new AppError(
      "MODEL_NOT_CONFIGURED",
      `no model configured for the "${task}" task (${key} is unset) — ask your admin to configure one`,
    );
  }
  return model;
}

let provider: AiProvider | undefined;

export function getProvider(): AiProvider {
  if (provider !== undefined) return provider;
  if (config.BREADCRUMB_LLM_BASE_URL === undefined) {
    throw new AppError(
      "MODEL_NOT_CONFIGURED",
      "no LLM provider configured (BREADCRUMB_LLM_BASE_URL is unset) — ask your admin to configure one",
    );
  }
  const apiKey = config.BREADCRUMB_LLM_API_KEY ?? "breadcrumb-local";
  provider = new OpenAIProvider(
    new OpenAI({ baseURL: config.BREADCRUMB_LLM_BASE_URL, apiKey }),
  );
  return provider;
}

/** Test seam: substitute a Recording/Replay provider. Not for prod use. */
export function _setProviderForTests(p: AiProvider): void {
  provider = p;
}
