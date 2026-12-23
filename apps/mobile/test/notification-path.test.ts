import { describe, expect, it } from "vitest";
import { issueFromPath } from "../src/notification-path";

describe("ścieżka z powiadomienia", () => {
  it("otwiera zadanie, a nieznane ścieżki pomija", () => {
    expect(issueFromPath("/issue/MAG-12")).toBe("MAG-12");
    expect(issueFromPath("/issue/mag-12")).toBe("MAG-12");
    for (const path of ["/issue/", "/issue/MAG", "/issue/MAG-12/edit", "/issue/..%2Fme", "/project/MAG-12", "/", ""]) {
      expect(issueFromPath(path)).toBeNull();
    }
  });
});
