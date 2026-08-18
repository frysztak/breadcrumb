// Versioned prompts (TECH_DESIGN T13): every prompt template carries the
// PROMPT_VERSION constant so eval runs and ai_usage rows can be attributed to
// a specific prompt revision. Bump when any prompt in this directory changes
// in a way that could affect output.
export const PROMPT_VERSION = "2";
