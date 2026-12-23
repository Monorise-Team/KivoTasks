import { describe, expect, it } from "vitest";
import { isUnsupportedMobileClient } from "@/server/client-version";

describe("najniższa wersja aplikacji na telefon (ADR-0047)", () => {
  it.each([
    ["kivotasks-mobile/1.1.9", true],
    ["kivotasks-mobile/0.9.0", true],
    ["kivotasks-mobile/1.2.0", false],
    ["kivotasks-mobile/1.2.0-dev.4", false],
    ["kivotasks-mobile/1.10.0", false],
    ["kivotasks-mobile/2.0.0", false],
    ["kivotasks-mobile/nowa", true],
    ["kivotasks-mobile", true],
    ["timotime-mobile/0.1.0", false],
    [null, false],
  ])("przy 1.2.0 klient %s: za stary %s", (client, expected) => {
    expect(isUnsupportedMobileClient(client, "1.2.0")).toBe(expected);
  });

  it("bez ustawionej wersji nic nie blokuje, a literówka w ustawieniu jest błędem", () => {
    expect(isUnsupportedMobileClient("kivotasks-mobile/0.0.1", "")).toBe(false);
    expect(() => isUnsupportedMobileClient("kivotasks-mobile/0.0.1", "1,2")).toThrow(/KIVOTASKS_MOBILE_MIN_VERSION/);
  });
});
