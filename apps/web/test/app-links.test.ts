import { MONORISE_APP_URLS } from "@monorise-team/config/apps";
import { describe, expect, it } from "vitest";
import { appSwitchHref } from "@/app/app/app-links";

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

  it("na serwerze testowym prowadzi do aplikacji testowych", () => {
    const href = appSwitchHref("portal", "anna@acme.test", MONORISE_APP_URLS.staging.kivotasks);
    expect(new URL(href!).origin).toBe(MONORISE_APP_URLS.staging.portal);
  });

  it("zwraca undefined na podglądzie i dla nieprawidłowego adresu", () => {
    expect(appSwitchHref("timotime", "anna@acme.test", "https://kivotasks-pr-123.vercel.app")).toBeUndefined();
    expect(appSwitchHref("portal", "anna@acme.test", "not-a-url")).toBeUndefined();
  });
});
