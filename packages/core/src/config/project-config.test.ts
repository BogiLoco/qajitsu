import { describe, expect, it } from "vitest";
import { ConfigError } from "../errors.js";
import { browserEngine, webCombinations, parseProjectConfig, type WebBrowser } from "./project-config.js";

const valid = {
  project: "shop",
  jira: {
    project_key: "SHOP",
    base_url: "https://jira.example.com",
    email: "secret://env/JIRA_EMAIL",
    token: "secret://env/JIRA_TOKEN",
  },
  code_hosts: {
    github: { type: "github", token: "secret://env/GITHUB_TOKEN" },
    gitlab: { type: "gitlab", base_url: "https://gitlab.example.com", token: "secret://env/GITLAB_TOKEN" },
  },
  repos: {
    backend: { host: "gitlab", path: "acme/shop-backend" },
    web: { host: "github", path: "acme/shop-web", default_ref: "develop" },
  },
};

describe("parseProjectConfig (REQ-GEN-01, REQ-CTX-02)", () => {
  it("accepts a GitHub + GitLab project and applies defaults", () => {
    const config = parseProjectConfig(valid);
    expect(config.repos["backend"]?.default_ref).toBe("main");
    expect(config.test_types).toEqual(["api"]);
    expect(config.change_discovery).toContain("jira_dev_panel");
  });

  it("rejects plain-text tokens (REQ-CFG-03)", () => {
    const raw = { ...valid, code_hosts: { github: { type: "github", token: "ghp_plain" } }, repos: {} };
    expect(() => parseProjectConfig(raw)).toThrow(ConfigError);
  });

  it("rejects unknown keys so typos surface early", () => {
    expect(() => parseProjectConfig({ ...valid, jria: {} })).toThrow(/Invalid configuration/);
  });

  it("lists every issue with its path", () => {
    try {
      parseProjectConfig({ project: "Shop", jira: {} }, "test.yaml");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const issues = (error as ConfigError).context["issues"] as string[];
      expect(issues.some((i) => i.startsWith("project:"))).toBe(true);
      expect(issues.some((i) => i.startsWith("jira.project_key:"))).toBe(true);
    }
  });

  it("rejects repos pointing at an undefined code host", () => {
    const raw = { ...valid, repos: { x: { host: "bitbucket", path: "a/b" } } };
    expect(() => parseProjectConfig(raw)).toThrow(ConfigError);
  });

  it("REQ-CFG-03/AC1: rejects a plain-text Jira token", () => {
    const raw = { ...valid, jira: { ...valid.jira, token: "plain-api-token" } };
    const error = (() => {
      try {
        parseProjectConfig(raw);
        return undefined;
      } catch (e) {
        return e as ConfigError;
      }
    })();
    expect(error?.context["issues"]).toEqual(["jira.token: Expected a secret:// reference"]);
  });

  it("REQ-CTX-01: Jira Cloud needs base_url, email and token; file mode needs tickets_dir", () => {
    expect(() => parseProjectConfig({ ...valid, jira: { project_key: "SHOP" } })).toThrow(ConfigError);
    try {
      parseProjectConfig({ ...valid, jira: { type: "file", project_key: "SHOP" } });
      expect.unreachable();
    } catch (error) {
      expect((error as ConfigError).context["issues"]).toEqual([
        "jira.tickets_dir: Required when jira.type is 'file'",
      ]);
    }
    const file = parseProjectConfig({
      ...valid,
      jira: { type: "file", project_key: "SHOP", tickets_dir: "../t" },
    });
    expect(file.jira.type).toBe("file");
  });

  it("REQ-WS-01/AC4: workspace root is optional and defaults later to the home directory", () => {
    expect(parseProjectConfig(valid).workspace).toEqual({});
    expect(parseProjectConfig({ ...valid, workspace: { root: "~/runs" } }).workspace.root).toBe("~/runs");
  });

  it("REQ-CTX-02/AC3: a GitHub host authenticates with a token or a GitHub App, never both", () => {
    const app = { app_id: 123, installation_id: "456", private_key: "secret://env/GH_APP_KEY" };
    const withApp = parseProjectConfig({
      ...valid,
      code_hosts: { ...valid.code_hosts, github: { type: "github", app } },
    });
    expect(withApp.code_hosts["github"]?.app).toEqual({ ...app, app_id: "123" });
    expect(() =>
      parseProjectConfig({
        ...valid,
        code_hosts: { ...valid.code_hosts, github: { type: "github", app, token: "secret://env/T" } },
      }),
    ).toThrow(ConfigError);
    expect(() =>
      parseProjectConfig({ ...valid, code_hosts: { ...valid.code_hosts, gitlab: { type: "gitlab", app } } }),
    ).toThrow(ConfigError);
  });

  it("REQ-NFR-04: a local code host needs a root and takes no credentials", () => {
    const local = parseProjectConfig({
      ...valid,
      code_hosts: { ...valid.code_hosts, local: { type: "local", root: "~/.qa-demo/git" } },
    });
    expect(local.code_hosts["local"]?.root).toBe("~/.qa-demo/git");
    for (const bad of [
      { type: "local" },
      { type: "local", root: "x", token: "secret://env/T" },
      { type: "github", root: "x", token: "secret://env/T" },
    ]) {
      expect(() => parseProjectConfig({ ...valid, code_hosts: { ...valid.code_hosts, bad } })).toThrow(
        ConfigError,
      );
    }
  });

  it("REQ-WS-01: repo and host aliases are safe folder names", () => {
    for (const alias of ["../results", "..", "a/b", "-x", "Results"]) {
      expect(() =>
        parseProjectConfig({ ...valid, repos: { [alias]: { host: "github", path: "a/b" } } }),
      ).toThrow(ConfigError);
      expect(() =>
        parseProjectConfig({
          ...valid,
          repos: {},
          code_hosts: { [alias]: { type: "github", token: "secret://env/T" } },
        }),
      ).toThrow(ConfigError);
    }
  });

  it("REQ-LLM-02/AC2: provider definitions live in models.providers and roles must reference them", () => {
    const models = {
      providers: {
        cloud: { type: "anthropic", api_key: "secret://env/ANTHROPIC_API_KEY" },
        local: {
          type: "ollama",
          base_url: "http://localhost:11434/api",
          models: { "qwen3:32b": { tools: true, context_window: 32768 } },
        },
        company: {
          type: "openai-compatible",
          base_url: "https://litellm.example.com/v1",
          api_key: "secret://env/LITELLM_KEY",
        },
      },
      roles: { default: "cloud/claude-sonnet-5", summary: "local/qwen3:32b" },
      token_budget: 500000,
    };
    const config = parseProjectConfig({ ...valid, models });
    expect(config.models.providers["local"]?.models["qwen3:32b"]).toEqual({
      tools: true,
      context_window: 32768,
    });
    expect(() =>
      parseProjectConfig({ ...valid, models: { ...models, roles: { default: "nope/x" } } }),
    ).toThrow(ConfigError);
    expect(() => parseProjectConfig({ ...valid, models: { providers: { a: { type: "openai" } } } })).toThrow(
      ConfigError,
    );
    expect(() =>
      parseProjectConfig({ ...valid, models: { providers: { a: { type: "openai-compatible" } } } }),
    ).toThrow(ConfigError);
    expect(() =>
      parseProjectConfig({ ...valid, models: { providers: { a: { type: "openai", api_key: "sk-plain" } } } }),
    ).toThrow(ConfigError);
  });
});

describe("model gateways (REQ-LLM-10)", () => {
  it("REQ-LLM-10/AC1: an openai-compatible provider may be a LiteLLM or OpenRouter gateway; no other type can", () => {
    const gateway = (type: string, kind: string) => ({
      ...valid,
      models: {
        providers: {
          gw: {
            type,
            base_url: "https://gateway.example.test/v1",
            api_key: "secret://env/GW_KEY",
            gateway: kind,
          },
        },
      },
    });
    expect(parseProjectConfig(gateway("openai-compatible", "litellm")).models.providers["gw"]?.gateway).toBe(
      "litellm",
    );
    expect(
      parseProjectConfig(gateway("openai-compatible", "openrouter")).models.providers["gw"]?.gateway,
    ).toBe("openrouter");
    expect(() => parseProjectConfig(gateway("openai", "litellm"))).toThrow(
      /Only an openai-compatible provider/,
    );
    expect(() => parseProjectConfig(gateway("openai-compatible", "bedrock"))).toThrow(ConfigError);
  });
});

describe("web matrix (REQ-EXEC-13)", () => {
  it("REQ-EXEC-13/AC1: every browser × viewport, primary first; without a matrix one combination of web.browser", () => {
    const base = { project: "demo", jira: { type: "file", tickets_dir: "t", project_key: "DEMO" } };
    expect(webCombinations(parseProjectConfig(base).web).map((c) => c.id)).toEqual(["chromium-desktop"]);
    const matrix = parseProjectConfig({
      ...base,
      web: {
        matrix: {
          browsers: ["chromium", "webkit"],
          viewports: [
            { name: "desktop", width: 1280, height: 800 },
            { name: "mobile", width: 390, height: 844 },
          ],
        },
      },
    }).web;
    expect(webCombinations(matrix).map((c) => c.id)).toEqual([
      "chromium-desktop",
      "chromium-mobile",
      "webkit-desktop",
      "webkit-mobile",
    ]);
    expect(webCombinations(matrix)[1]?.viewport).toEqual({ name: "mobile", width: 390, height: 844 });
  });

  it("REQ-EXEC-63/AC1: emulated devices are combinations next to the viewports, named after the device", () => {
    const base = { project: "demo", jira: { type: "file", tickets_dir: "t", project_key: "DEMO" } };
    const web = parseProjectConfig({
      ...base,
      web: { matrix: { browsers: ["chromium", "webkit"], devices: ["iPhone 15", "Pixel 7"] } },
    }).web;
    expect(webCombinations(web).map((c) => [c.id, c.device])).toEqual([
      ["chromium-desktop", undefined],
      ["chromium-iphone-15", "iPhone 15"],
      ["chromium-pixel-7", "Pixel 7"],
      ["webkit-desktop", undefined],
      ["webkit-iphone-15", "iPhone 15"],
      ["webkit-pixel-7", "Pixel 7"],
    ]);
    expect(() =>
      parseProjectConfig({ ...base, web: { matrix: { browsers: ["chromium"], devices: ["../x"] } } }),
    ).toThrow();
  });

  it("REQ-EXEC-66/AC1+AC4: channels and farm-only browsers are matrix browsers; the primary one runs here", () => {
    const base = { project: "demo", jira: { type: "file", tickets_dir: "t", project_key: "DEMO" } };
    const web = parseProjectConfig({
      ...base,
      web: { browser: "msedge", matrix: { browsers: ["chrome", "msedge-beta", "safari", "firefox@128"] } },
    }).web;
    expect(web.browser).toBe("msedge");
    expect(webCombinations(web).map((c) => c.id)).toEqual([
      "chrome-desktop",
      "msedge-beta-desktop",
      "safari-desktop",
      "firefox-128-desktop",
    ]);
    expect(
      ["chrome", "msedge-beta", "safari", "firefox@128"].map((b) => browserEngine(b as WebBrowser)),
    ).toEqual(["chromium", "chromium", undefined, undefined]);
    expect(() =>
      parseProjectConfig({ ...base, web: { matrix: { browsers: ["safari", "chromium"] } } }),
    ).toThrow("the first browser is the primary run on this machine");
    expect(() =>
      parseProjectConfig({ ...base, web: { matrix: { browsers: ["chromium", "opera"] } } }),
    ).toThrow();
    expect(() => parseProjectConfig({ ...base, web: { browser: "safari" } })).toThrow();
  });

  describe("approval flow (REQ-PLAN-10)", () => {
    it("REQ-PLAN-10/AC1: by default a person approves; a model step needs a model named explicitly", () => {
      expect(parseProjectConfig(valid).approval).toEqual({
        flow: ["person"],
        model_only: "as-computed",
        jira: "off",
      });
      expect(
        parseProjectConfig({ ...valid, approval: { flow: ["model", "person"], model: "local/qwen3:14b" } })
          .approval,
      ).toMatchObject({ flow: ["model", "person"], model: "local/qwen3:14b" });
      expect(() => parseProjectConfig({ ...valid, approval: { flow: ["model"] } })).toThrow(
        /Invalid configuration/,
      );
      expect(() => parseProjectConfig({ ...valid, approval: { flow: [] } })).toThrow(/Invalid configuration/);
      expect(
        parseProjectConfig({
          ...valid,
          approval: { flow: ["model"], model: "local/qwen3:14b", model_only: "review" },
        }).approval.model_only,
      ).toBe("review");
    });
  });

  it("REQ-PUB-10/AC3: the decision policy defaults to GO only when every case PASSED; must-have cases have no tolerance to set", () => {
    const base = { project: "demo", jira: { type: "file", tickets_dir: "t", project_key: "DEMO" } };
    expect(parseProjectConfig(base).decision).toEqual({ version: "1", tolerate: { medium: [], low: [] } });
    expect(
      parseProjectConfig({ ...base, decision: { version: "2026-10", tolerate: { low: ["FAILED"] } } })
        .decision,
    ).toEqual({ version: "2026-10", tolerate: { medium: [], low: ["FAILED"] } });
    expect(() => parseProjectConfig({ ...base, decision: { tolerate: { high: ["FAILED"] } } })).toThrow();
    expect(() => parseProjectConfig({ ...base, decision: { tolerate: { low: ["PASSED"] } } })).toThrow();
  });

  it("REQ-CFG-01: an invalid configuration names every problem in its message, so every command shows them", () => {
    const base = { project: "demo", jira: { type: "file", tickets_dir: "t", project_key: "DEMO" } };
    let message = "";
    try {
      parseProjectConfig({ ...base, decision: { tolerate: { high: ["FAILED"] } } }, ".qa/qa.project.yaml");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(
      /^Invalid configuration in \.qa\/qa\.project\.yaml:\n {2}- decision\.tolerate: .*high/,
    );
  });
});

describe("model providers over https (REQ-LLM-16)", () => {
  const withProvider = (provider: Record<string, unknown>) => ({
    ...valid,
    models: { providers: { box: { type: "ollama", ...provider } } },
  });
  const problem = (provider: Record<string, unknown>): string => {
    try {
      parseProjectConfig(withProvider(provider));
      return "";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };

  it("REQ-LLM-16/AC1: https anywhere and http to this machine load; http to another machine names the provider and the opt-in", () => {
    for (const base_url of [
      "https://models.example.com/v1",
      "http://localhost:11434",
      "http://127.0.0.1:4000/v1",
      "http://[::1]:11434",
    ])
      expect(problem({ base_url })).toBe("");
    for (const base_url of [
      "http://gpu-box.lan:11434",
      "http://192.168.1.20:11434",
      "http://localhost.example.com",
      "http://127.0.0.1.example.com",
      "ftp://models.example.com",
    ]) {
      const message = problem({ base_url });
      expect(message).toContain("models.providers.box.base_url");
      expect(message).toContain("insecure_http: true");
    }
  });

  it("REQ-LLM-16/AC2: insecure_http: true allows plain http to another machine, and only http", () => {
    expect(problem({ base_url: "http://gpu-box.lan:11434", insecure_http: true })).toBe("");
    expect(problem({ base_url: "ftp://gpu-box.lan", insecure_http: true })).toContain("base_url");
  });
});

describe("notification channels (REQ-PUB-12, ADR-0022)", () => {
  it("REQ-PUB-12/AC1: an e-mail channel takes an SMTP server, a sender, recipients and a password reference", () => {
    const config = parseProjectConfig({
      ...valid,
      notifications: {
        channels: [
          { name: "chat", type: "slack", url: "secret://env/SLACK_HOOK" },
          {
            name: "mail",
            type: "email",
            host: "smtp.example.com",
            username: "qa-bot",
            password: "secret://env/SMTP_PASSWORD",
            from: "qa-bot@example.com",
            to: ["qa-team@example.com"],
          },
        ],
      },
    });
    const mail = config.notifications.channels[1];
    expect(mail).toMatchObject({ type: "email", port: 587, security: "starttls" });
    expect(mail?.on.length).toBeGreaterThan(1);
  });

  it("REQ-PUB-12/AC1: an e-mail password is a secret reference, never a value; a channel of one type has no fields of another", () => {
    const mail = {
      name: "mail",
      type: "email",
      host: "smtp.example.com",
      username: "qa-bot",
      password: "secret://env/SMTP_PASSWORD",
      from: "qa-bot@example.com",
      to: ["qa-team@example.com"],
    };
    const parse = (channel: Record<string, unknown>) => () =>
      parseProjectConfig({ ...valid, notifications: { channels: [channel] } });
    expect(parse(mail)).not.toThrow();
    expect(parse({ ...mail, password: "hunter2-fictional" })).toThrow(ConfigError);
    expect(parse({ ...mail, url: "secret://env/HOOK" })).toThrow(ConfigError);
    expect(parse({ ...mail, to: [] })).toThrow(ConfigError);
    expect(parse({ ...mail, from: "qa-bot@example.com\r\nBcc: x@example.com" })).toThrow(ConfigError);
    expect(parse({ ...mail, security: "none" })).toThrow(ConfigError);
    expect(parse({ ...mail, security: "none", host: "127.0.0.1" })).not.toThrow();
    expect(parse({ ...mail, password: undefined })).toThrow(ConfigError);
    expect(parse({ name: "chat", type: "slack", url: "secret://env/HOOK", to: ["a@example.com"] })).toThrow(
      ConfigError,
    );
  });
});
