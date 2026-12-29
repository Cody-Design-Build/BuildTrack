import assert from "node:assert/strict";
import { test } from "node:test";
import { httpsOrigin } from "./installation.ts";

test("hosted services require an explicit HTTPS origin", () => {
  for (const value of [
    undefined,
    "",
    "http://example.org",
    "https://user@example.org",
    "https://example.org/path",
    "https://example.org?query",
  ])
    assert.throws(() => httpsOrigin(value));
  assert.equal(
    httpsOrigin("https://app.example.org"),
    "https://app.example.org",
  );
});
