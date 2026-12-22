import { randomInt } from "node:crypto";

// Leaves out characters that are easy to misread when a password is written
// down or read aloud: 0/O/o, 1/l/I.
const ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

/**
 * Returns a cryptographically random password made of letters and digits.
 */
export const generateTemporaryPassword = (length = 8) => {
  let password = "";
  for (let index = 0; index < length; index += 1) {
    password += ALPHABET[randomInt(ALPHABET.length)];
  }
  return password;
};
