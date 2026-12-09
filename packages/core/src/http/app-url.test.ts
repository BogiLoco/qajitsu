import { describe, expect, it } from "vitest";
import { appUrl } from "./app-url.js";

describe("paths of an application under a sub-path (REQ-ENV-14)", () => {
  it("REQ-ENV-14/AC1+AC2: a path is resolved under the path of base_url, with or without its trailing slash", () => {
    for (const base of ["https://host.example/shop", "https://host.example/shop/"]) {
      expect(appUrl(base, "/cart").href).toBe("https://host.example/shop/cart");
      expect(appUrl(base, "cart?x=1#top").href).toBe("https://host.example/shop/cart?x=1#top");
      expect(appUrl(base, "/").href).toBe("https://host.example/shop/");
      expect(appUrl(base, "").href).toBe("https://host.example/shop/");
    }
    // Without a path nothing changes.
    expect(appUrl("http://127.0.0.1:3000", "/health").href).toBe("http://127.0.0.1:3000/health");
    expect(appUrl("http://127.0.0.1:3000/", "/a/b").href).toBe("http://127.0.0.1:3000/a/b");
    // A full URL stays as it is (the allowlist still checks it).
    expect(appUrl("https://host.example/shop", "https://idp.example/login").href).toBe(
      "https://idp.example/login",
    );
  });

  it("REQ-ENV-14/AC3: a path that would leave the application's path is refused", () => {
    for (const path of ["/../admin", "../admin", "/%2e%2e/admin", "/a/../../admin", "/%2E%2E%2Fadmin"])
      expect(() => appUrl("https://host.example/shop", path), path).toThrow(/outside/);
    // Inside the application dots are fine.
    expect(appUrl("https://host.example/shop", "/a/../b").href).toBe("https://host.example/shop/b");
  });
});
