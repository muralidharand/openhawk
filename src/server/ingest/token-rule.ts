import { Schema } from "effect";

import { matches } from "../lib/ids.ts";

export const MAX_TOKEN_BYTES = 64;
const PERSONAL_API_KEY_PREFIX = "phx_";
const SECRET_TOKEN_PREFIXES = [
  PERSONAL_API_KEY_PREFIX,
  "phs_",
  "pha_",
  "phr_",
  "phh_",
  "phe_",
] as const;

export type TokenProblem =
  | "empty"
  | "too_long"
  | "not_ascii"
  | "personal_api_key"
  | "secret_key"
  | "null_byte";

export const SECRET_KEY_MESSAGE =
  "This is a secret API key, not a project token. A project token starts with phc_.";

export const isSecretKey = (token: string): boolean =>
  SECRET_TOKEN_PREFIXES.some((prefix) => token.startsWith(prefix));

const isAscii = matches(Schema.String.check(Schema.isAscii()));

export const tokenProblem = (token: string): TokenProblem | undefined => {
  if (token === "") {
    return "empty";
  }
  if (new TextEncoder().encode(token).length > MAX_TOKEN_BYTES) {
    return "too_long";
  }
  if (!isAscii(token)) {
    return "not_ascii";
  }
  if (token.startsWith(PERSONAL_API_KEY_PREFIX)) {
    return "personal_api_key";
  }
  if (isSecretKey(token)) {
    return "secret_key";
  }
  return token.includes("\u0000") ? "null_byte" : undefined;
};
