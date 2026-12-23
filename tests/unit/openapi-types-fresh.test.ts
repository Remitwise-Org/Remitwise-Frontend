import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import openapiTS from "openapi-typescript";

function normalize(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

describe("OpenAPI types freshness", () => {
  it("src/api/types.ts matches the types generated from openapi.yaml", async () => {
    const specUrl = new URL("../../openapi.yaml", import.meta.url);
    const expected = normalize(await openapiTS(specUrl));
    const actual = normalize(
      readFileSync(new URL("../../src/api/types.ts", import.meta.url), "utf8"),
    );

    expect(
      actual,
      [
        "src/api/types.ts is out of sync with openapi.yaml.",
        "Run `npm run generate:types` to regenerate it, then commit the result.",
      ].join("\n"),
    ).toBe(expected);
  });
});
