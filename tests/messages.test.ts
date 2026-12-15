import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { messagesFor } from "../src/ui/messages";

function messageShape(value: unknown): unknown {
  if (typeof value === "string")
    return (value.match(/\{[^{}]+\}/g) ?? []).sort();
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a message string or group");
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, messageShape(child)]),
  );
}

const directory = "src/ui/locales";
for (const file of readdirSync(directory).filter((name) =>
  name.endsWith(".json"),
)) {
  it(`loads ${file} with the English keys and placeholders`, () => {
    const messages = JSON.parse(readFileSync(join(directory, file), "utf8"));
    expect(messagesFor(file.slice(0, -5))).toEqual(messages);
    expect(messageShape(messages)).toEqual(messageShape(messagesFor("en")));
  });
}
