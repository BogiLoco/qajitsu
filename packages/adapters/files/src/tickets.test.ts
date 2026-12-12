import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TicketKeySchema } from "@qajitsu/core";
import { afterEach, describe, expect, it } from "vitest";
import { createFileTicketSource } from "./tickets.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
const folder = async () => {
  const d = await mkdtemp(join(tmpdir(), "qj-tickets-"));
  dirs.push(d);
  return d;
};
const key = (k: string) => TicketKeySchema.parse(k);

const MD = `---
key: SHOP-7
summary: Cart total with discount codes
status: Ready for QA
labels: [cart, api]
---

## Description

A shopper sees the final price before checkout.
One code per cart.

## Acceptance criteria

- GET /cart returns the total rounded once to 2 decimals.
- POST /cart/discount with a valid code reduces the total.
1. A second code replaces the first.
`;

describe("Markdown ticket files (REQ-CTX-21/AC1)", () => {
  it("REQ-CTX-21/AC1: a Markdown ticket is read with its front matter, description and criteria in order", async () => {
    const dir = await folder();
    await writeFile(join(dir, "SHOP-7.md"), MD);
    const t = await createFileTicketSource(dir).getTicket(key("SHOP-7"));
    expect(t).toMatchObject({
      key: "SHOP-7",
      summary: "Cart total with discount codes",
      status: "Ready for QA",
      labels: ["cart", "api"],
      description: "A shopper sees the final price before checkout.\nOne code per cart.",
      acceptanceCriteria: [
        "GET /cart returns the total rounded once to 2 decimals.",
        "POST /cart/discount with a valid code reduces the total.",
        "A second code replaces the first.",
      ],
    });
  });

  it("REQ-CTX-21/AC1: a ticket without criteria, summary or a matching key, or in two formats, is an error naming the file", async () => {
    const dir = await folder();
    const source = createFileTicketSource(dir);
    await writeFile(
      join(dir, "SHOP-8.md"),
      MD.replace("key: SHOP-7", "key: SHOP-8").replace(/## Acceptance criteria[\s\S]*/, ""),
    );
    await expect(source.getTicket(key("SHOP-8"))).rejects.toThrow(/SHOP-8\.md.*criteri/);
    await writeFile(
      join(dir, "SHOP-9.md"),
      MD.replace("key: SHOP-7", "key: SHOP-9").replace("summary: Cart total with discount codes\n", ""),
    );
    await expect(source.getTicket(key("SHOP-9"))).rejects.toThrow(/SHOP-9\.md.*summary/);
    await writeFile(join(dir, "SHOP-10.md"), MD);
    await expect(source.getTicket(key("SHOP-10"))).rejects.toThrow(/SHOP-10\.md.*key/);
    await writeFile(join(dir, "SHOP-7.md"), MD);
    await writeFile(
      join(dir, "SHOP-7.json"),
      JSON.stringify({ key: "SHOP-7", summary: "s", acceptanceCriteria: ["a"] }),
    );
    await expect(source.getTicket(key("SHOP-7"))).rejects.toThrow(/both SHOP-7\.json and SHOP-7\.md/);
  });

  it("REQ-CTX-21/AC1: JSON tickets read as before", async () => {
    const dir = await folder();
    await writeFile(
      join(dir, "SHOP-1.json"),
      JSON.stringify({ key: "SHOP-1", summary: "s", acceptanceCriteria: ["a"] }),
    );
    expect((await createFileTicketSource(dir).getTicket(key("SHOP-1"))).acceptanceCriteria).toEqual(["a"]);
  });
});
