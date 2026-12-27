import type { UiElementFact } from "@qajitsu/core";

const decode = (v: string): string =>
  v
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d{1,6});/g, (_, n: string) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, n: string) =>
      String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff)),
    )
    .replace(/&amp;/g, "&");

/** The attributes of one XML start tag, decoded. */
export const attributes = (tag: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/\s([\w:-]+)="([^"]*)"/g))
    if (m[1] !== undefined) out[m[1]] = decode(m[2] ?? "");
  return out;
};

/** An attribute value, or undefined when it is missing or empty. */
const value = (v: string | undefined): string | undefined => (v === undefined || v === "" ? undefined : v);

/**
 * The elements of a native screen from its Appium page source (REQ-EXEC-22/AC1): every visible element with an
 * accessibility id, a resource id or a text. The accessibility id is what `testid:` finds (`~id` in Appium).
 *
 * @param xml - `getPageSource()` of UiAutomator2 (Android) or XCUITest (iOS).
 * @param platform - Which driver produced it.
 */
export function pageSourceElements(xml: string, platform: "android" | "ios"): UiElementFact[] {
  const elements: UiElementFact[] = [];
  for (const m of xml.matchAll(/<([A-Za-z][\w.]*)(\s[^>]*?)?\/?>/g)) {
    const a = attributes(m[2] ?? "");
    if (platform === "android") {
      const kind = a["class"] ?? m[1] ?? "";
      if (kind === "hierarchy" || a["displayed"] === "false") continue;
      const desc = value(a["content-desc"]);
      // REQ-EXEC-68/AC4: a content-desc with line breaks is Flutter's merged texts, not an id an author can name;
      // its lines stay apart, since `text:` finds one line (REQ-EXEC-68/AC1).
      const merged = desc?.includes("\n") === true;
      const testid = merged ? undefined : desc;
      const resourceId = value(a["resource-id"])?.replace(/^.*:id\//, "");
      const text = value(a["text"]) ?? (merged ? desc : undefined);
      if (!testid && !resourceId && !text) continue;
      elements.push({
        role: kind.split(".").at(-1),
        ...(testid ? { testid } : {}),
        ...(resourceId ? { resourceId } : {}),
        ...(text ? { text } : {}),
        ...(a["enabled"] === "false" ? { disabled: true } : {}),
        ...(a["checked"] === "true" ? { checked: true } : {}),
      });
    } else {
      if (a["type"] === undefined || a["visible"] === "false") continue;
      const testid = value(a["name"]);
      const text = value(a["label"]) ?? value(a["value"]);
      if (!testid && !text) continue;
      elements.push({
        role: a["type"].replace(/^XCUIElementType/, ""),
        ...(testid ? { testid } : {}),
        ...(text ? { text } : {}),
        ...(a["enabled"] === "false" ? { disabled: true } : {}),
        ...(a["value"] === "1" && /Switch|CheckBox/.test(a["type"]) ? { checked: true } : {}),
      });
    }
  }
  return elements;
}
