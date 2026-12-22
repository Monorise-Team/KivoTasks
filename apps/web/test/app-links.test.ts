import { MONORISE_APP_URLS } from "@monorise-team/config/apps";
import { describe, expect, it } from "vitest";
import { appEnvironment, appSwitchHref } from "@/app/app/app-links";

describe("rozpoznawanie środowiska aplikacji", () => {
  it("rozpoznaje lokalne pochodzenia aplikacji", () => {
    expect(appEnvironment("http://kivotasks.localhost:3500")).toBe("local");
    expect(appEnvironment("http://localhost:3500")).toBe("local");
    expect(appEnvironment("http://127.0.0.1:3500")).toBe("local");
  });

  it("rozpoznaje produkcyjne pochodzenie KivoTasks", () => {
    expect(appEnvironment(MONORISE_APP_URLS.production.kivotasks)).toBe("production");
  });

  it("zwraca null dla podglądu i nieprawidłowego adresu", () => {
    expect(appEnvironment("https://kivotasks-pr-123.vercel.app")).toBeNull();
    expect(appEnvironment("")).toBeNull();
    expect(appEnvironment("not-a-url")).toBeNull();
  });
});

describe("budowanie adresów przełącznika aplikacji", () => {
  it("zwraca adres logowania docelowej aplikacji z returnTo i login_hint", () => {
    const localHref = appSwitchHref("timotime", "anna@acme.test", "http://kivotasks.localhost:3500");
    expect(localHref).toBeDefined();
    const localUrl = new URL(localHref!);
    expect(localUrl.origin).toBe(MONORISE_APP_URLS.local.timotime);
    expect(localUrl.pathname).toBe("/api/auth/sign-in");
    expect(localUrl.searchParams.get("returnTo")).toBe("/");
    expect(localUrl.searchParams.get("login_hint")).toBe("anna@acme.test");

    const prodHref = appSwitchHref("portal", "anna@acme.test", MONORISE_APP_URLS.production.kivotasks);
    expect(prodHref).toBeDefined();
    const prodUrl = new URL(prodHref!);
    expect(prodUrl.origin).toBe(MONORISE_APP_URLS.production.portal);
    expect(prodUrl.pathname).toBe("/api/auth/sign-in");
    expect(prodUrl.searchParams.get("returnTo")).toBe("/");
    expect(prodUrl.searchParams.get("login_hint")).toBe("anna@acme.test");
  });

  it("zwraca undefined na podglądzie i dla nieprawidłowego adresu", () => {
    expect(appSwitchHref("timotime", "anna@acme.test", "https://kivotasks-pr-123.vercel.app")).toBeUndefined();
    expect(appSwitchHref("portal", "anna@acme.test", "not-a-url")).toBeUndefined();
  });
});
