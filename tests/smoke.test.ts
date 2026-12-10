import { describe, expect, it } from "vitest";
import { cn } from "@/lib/utils";

describe("Vitest and TypeScript setup", () => {
  it("resolves the @/* path alias and executes TypeScript assertions", () => {
    expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4");
  });
});
