// Per-language strip-word registry (T8 step 1). Add a language by dropping a
// strip-words.<lang>.ts file in this directory and registering it here.
import { stripWordsEn } from "./strip-words.en.js";
import { stripWordsPl } from "./strip-words.pl.js";

export const STRIP_WORDS_BY_LANGUAGE: Readonly<
  Record<string, readonly string[]>
> = {
  en: stripWordsEn,
  pl: stripWordsPl,
};
