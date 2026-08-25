import {
  config,
  hasEmbeddings,
  hasTranscription,
  hasVision,
} from "../../config.js";
import { protectedProcedure, t } from "../init.js";

/**
 * Instance settings (breadcrumb-2dn.10). One procedure today — capabilities
 * — consumed by the capture screen (disables the photo lane without a vision
 * model) and the settings screen (states vision, video transcription and
 * search modes, TECH_DESIGN
 * T7.2: a silently degraded instance reads as "the app is bad").
 *
 * Deliberately booleans + language, never model names or endpoints: the
 * client learns what a feature CAN do, not what backs it.
 */
export const settingsRouter = t.router({
  capabilities: protectedProcedure.query(() => ({
    hasVision,
    hasEmbeddings,
    hasTranscription,
    primaryLanguage: config.PRIMARY_LANGUAGE,
  })),
});
