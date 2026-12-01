import { cp } from "node:fs/promises";
for (const name of [
  "skills",
  "docs",
  "examples",
  "README.md",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "CHANGELOG.md",
]) {
  await cp(
    new URL("../" + name, import.meta.url),
    new URL("../packages/cli/" + name, import.meta.url),
    { recursive: true },
  );
}
