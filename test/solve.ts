import { createHash } from "node:crypto";

/** An ALTCHA puzzle, as Listmonk and the contact form each give one. */
export interface Puzzle {
  algorithm: string;
  challenge: string;
  maxNumber: number;
  salt: string;
  signature: string;
}

/** Solves a puzzle as the website's script does, and returns the form's `altcha` field. */
export function solve({ algorithm, challenge, maxNumber, salt, signature }: Puzzle): string {
  for (let number = 0; number <= maxNumber; number++) {
    if (
      createHash("sha256")
        .update(salt + number)
        .digest("hex") === challenge
    ) {
      return Buffer.from(JSON.stringify({ algorithm, challenge, number, salt, signature })).toString("base64");
    }
  }
  throw new Error("The puzzle has no answer.");
}
