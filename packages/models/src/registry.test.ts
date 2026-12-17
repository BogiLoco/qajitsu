import http from "node:http";
import { AdapterError, parseProjectConfig } from "@qajitsu/core";
import { generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { createFakeFetch, jsonReply } from "../../../tests/support/fake-fetch.js";
import { modelProfile } from "./capabilities.js";
import { modelProviderContract } from "../../../tests/contract/model-provider.contract.js";
import { createModelRegistry } from "./registry.js";

const config = parseProjectConfig({
  project: "demo",
  jira: { type: "file", tickets_dir: "t", project_key: "DEMO" },
  models: {
    providers: {
      claude: { type: "anthropic", api_key: "secret://env/ANTHROPIC_API_KEY" },
      gpt: { type: "openai", api_key: "secret://env/OPENAI_API_KEY" },
      gem: { type: "google", api_key: "secret://env/GOOGLE_API_KEY" },
      local: {
        type: "ollama",
        base_url: "http://localhost:11434/api",
        models: { "my-model": { tools: true, context_window: 65536, think: false } },
      },
      company: {
        type: "openai-compatible",
        base_url: "https://litellm.example.com/v1",
        api_key: "secret://env/LITELLM_KEY",
      },
    },
    roles: { default: "claude/claude-sonnet-5", planner: "company/strong", summary: "local/qwen3:32b" },
  },
}).models;

const secrets: Record<string, string> = {
  "secret://env/ANTHROPIC_API_KEY": "anthropic-key",
  "secret://env/OPENAI_API_KEY": "openai-key",
  "secret://env/GOOGLE_API_KEY": "google-key",
  "secret://env/LITELLM_KEY": "litellm-key",
};
const resolveSecret = (ref: string): Promise<string> => Promise.resolve(secrets[ref] ?? "");

modelProviderContract("registry", () => createModelRegistry({ config, resolveSecret }), {
  defaultRef: "claude/claude-sonnet-5",
  plannerRef: "company/strong",
  apiKey: "anthropic-key",
});

describe("model registry (REQ-LLM-01, REQ-LLM-02)", () => {
  it("REQ-LLM-01/AC1: builds Anthropic, OpenAI and Google models through the AI SDK", async () => {
    const registry = createModelRegistry({ config, resolveSecret });
    for (const [ref, provider] of [
      ["claude/claude-sonnet-5", "anthropic"],
      ["gpt/gpt-5", "openai"],
      ["gem/gemini-3-pro", "google"],
    ] as const) {
      const resolved = await registry.resolve(ref);
      expect(typeof resolved.model === "object" && resolved.model.provider).toContain(provider);
      expect(resolved.profile.tools).toBe(true);
    }
  });

  it("REQ-LLM-01/AC3: OpenAI-compatible endpoints (LiteLLM) get base URL and API key", async () => {
    const fake = createFakeFetch([
      {
        method: "POST",
        match: /^\/v1\/chat\/completions$/,
        reply: jsonReply({
          id: "1",
          object: "chat.completion",
          created: 0,
          model: "strong",
          choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
        }),
      },
    ]);
    const registry = createModelRegistry({ config, resolveSecret, fetch: fake.fetch });
    const planner = await registry.forRole("planner");
    expect(planner.id).toBe("company/strong");
    const result = await generateText({ model: planner.model, prompt: "ping" });
    expect(result.text).toBe("OK");
    expect(fake.requests[0]?.url.origin).toBe("https://litellm.example.com");
    expect(fake.requests[0]?.headers["authorization"]).toBe("Bearer litellm-key");
  });

  it("REQ-LLM-01/AC8: a refused API key names the model and the secret reference, never the key", async () => {
    for (const status of [401, 403]) {
      const fake = createFakeFetch([
        {
          method: "POST",
          match: /^\/v1\/messages$/,
          reply: jsonReply(
            { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } },
            status,
          ),
        },
      ]);
      const registry = createModelRegistry({ config, resolveSecret, fetch: fake.fetch });
      const analyst = await registry.forRole("analyst");
      const error: unknown = await generateText({ model: analyst.model, prompt: "ping", maxRetries: 0 }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(AdapterError);
      const refused = error as AdapterError;
      expect(refused.code).toBe("MODEL_KEY_REFUSED");
      expect(refused.message).toContain("claude/claude-sonnet-5");
      expect(refused.message).toContain(`HTTP ${String(status)}`);
      expect(refused.message).toContain("secret://env/ANTHROPIC_API_KEY");
      expect(refused.message).toContain("qj doctor --models");
      expect(refused.message).toContain("invalid x-api-key");
      expect(JSON.stringify({ m: refused.message, c: refused.context })).not.toContain("anthropic-key");
    }
  });

  it("REQ-LLM-01/AC8: a provider message that repeats the key does not carry it on", async () => {
    const fake = createFakeFetch([
      {
        method: "POST",
        match: /^\/v1\/messages$/,
        reply: jsonReply(
          {
            type: "error",
            error: { type: "authentication_error", message: "Incorrect API key provided: anthropic-key" },
          },
          401,
        ),
      },
    ]);
    const registry = createModelRegistry({ config, resolveSecret, fetch: fake.fetch });
    const analyst = await registry.forRole("analyst");
    const error: unknown = await generateText({ model: analyst.model, prompt: "ping", maxRetries: 0 }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as AdapterError).code).toBe("MODEL_KEY_REFUSED");
    expect((error as AdapterError).message).not.toContain("anthropic-key");
    expect((error as AdapterError).message).toContain("Incorrect API key provided: [key]");
  });

  it("REQ-LLM-01/AC8: other provider errors pass through unchanged", async () => {
    const fake = createFakeFetch([
      {
        method: "POST",
        match: /^\/v1\/messages$/,
        reply: jsonReply({ type: "error", error: { type: "invalid_request_error", message: "bad" } }, 400),
      },
    ]);
    const registry = createModelRegistry({ config, resolveSecret, fetch: fake.fetch });
    const analyst = await registry.forRole("analyst");
    const error: unknown = await generateText({ model: analyst.model, prompt: "ping", maxRetries: 0 }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).not.toBeInstanceOf(AdapterError);
  });

  it("REQ-LLM-01/AC2: Ollama models talk to the configured base URL", async () => {
    const fake = createFakeFetch([
      {
        method: "POST",
        match: /^\/api\/chat$/,
        reply: jsonReply({
          model: "qwen3:32b",
          created_at: "2026-10-03T00:00:00Z",
          message: { role: "assistant", content: "OK" },
          done: true,
          done_reason: "stop",
          prompt_eval_count: 3,
          eval_count: 1,
        }),
      },
    ]);
    const registry = createModelRegistry({ config, resolveSecret, fetch: fake.fetch });
    const summary = await registry.forRole("summary");
    expect(summary.profile).toMatchObject({ tools: true, contextWindow: 32_768 });
    const result = await generateText({ model: summary.model, prompt: "ping" });
    expect(result.text).toBe("OK");
    expect(fake.requests[0]?.url.href).toBe("http://localhost:11434/api/chat");
    const mine = await registry.resolve("local/my-model");
    await generateText({ model: mine.model, prompt: "ping" }).catch(() => undefined);
    // A declared thinking mode is sent too: Qwen3 calls tools only with it (REQ-LLM-03).
    expect(JSON.parse(fake.requests[1]?.body ?? "{}")).toMatchObject({
      options: { num_ctx: 65536 },
      think: false,
    });
  });

  it("REQ-LLM-02/AC1: roles fall back to default; unknown providers are configuration errors", async () => {
    const registry = createModelRegistry({ config, resolveSecret });
    expect((await registry.forRole("analyst")).id).toBe("claude/claude-sonnet-5");
    await expect(registry.resolve("nope/x")).rejects.toMatchObject({ code: "MODEL_PROVIDER_UNKNOWN" });
  });

  it("injects extra providers such as mock models for tests", async () => {
    const mock = new MockLanguageModelV4();
    const registry = createModelRegistry({ config, resolveSecret, extra: { mock: () => mock } });
    const resolved = await registry.resolve("mock/any");
    expect(resolved.model).toBe(mock);
    expect(resolved.profile.tools).toBe(true);
  });
});

describe("capability profiles (REQ-LLM-03)", () => {
  it("REQ-LLM-03/AC1: built-in profiles are conservative for unknown local models; config overrides win", () => {
    expect(modelProfile("ollama", "some-unknown:7b")).toMatchObject({
      tools: false,
      structuredOutput: false,
    });
    expect(
      modelProfile("ollama", "some-unknown:7b", {
        tools: true,
        structured_output: true,
        context_window: 65536,
        cost_per_mtok: { input: 0, output: 0 },
      }),
    ).toEqual({
      tools: true,
      structuredOutput: true,
      vision: false,
      contextWindow: 65536,
      costPerMTok: { input: 0, output: 0 },
    });
    expect(modelProfile("anthropic", "claude-haiku-4-5")).toMatchObject({
      vision: true,
      contextWindow: 200_000,
    });
  });

  it("REQ-LLM-01/AC7: Ollama answers slower than the HTTP client's default still arrive; timeout_s bounds the wait", async () => {
    // A local Ollama stand-in that sends nothing until the answer is ready, like a long thinking model.
    const server = http.createServer((_req, res) => {
      setTimeout(() => {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            model: "slow",
            created_at: "2026-10-17T00:00:00Z",
            message: { role: "assistant", content: "late" },
            done: true,
            done_reason: "stop",
            prompt_eval_count: 1,
            eval_count: 1,
          }),
        );
      }, 2500);
    });
    await new Promise<void>((d) => server.listen(0, "127.0.0.1", d));
    const port = (server.address() as { port: number }).port;
    const local = (timeout_s: number) =>
      createModelRegistry({
        config: parseProjectConfig({
          project: "demo",
          jira: { type: "file", tickets_dir: "t", project_key: "DEMO" },
          models: {
            providers: { local: { type: "ollama", base_url: `http://127.0.0.1:${String(port)}`, timeout_s } },
            roles: { default: "local/slow" },
          },
        }).models,
        resolveSecret,
      });
    try {
      const patient = await local(30).forRole("summary");
      expect((await generateText({ model: patient.model, prompt: "ping", maxRetries: 0 })).text).toBe("late");
      const hasty = await local(1).forRole("summary");
      await expect(generateText({ model: hasty.model, prompt: "ping", maxRetries: 0 })).rejects.toThrow();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((d) => {
        server.close(() => {
          d();
        });
      });
    }
  }, 30_000);
});
