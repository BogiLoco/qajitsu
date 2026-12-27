import type { UiControl } from "@qajitsu/steps";
import { attributes } from "./page-source.js";

/** One element of a native screen with what is inside it. */
interface SourceNode {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: SourceNode[];
}

/** The elements of a page source in document order, as XPath counts them. */
function parse(xml: string): SourceNode[] {
  const all: SourceNode[] = [];
  const open: SourceNode[] = [];
  // Attribute values may hold ">", so a tag ends at the first ">" outside its quotes.
  for (const m of xml.matchAll(/<(\/)?([A-Za-z][\w.$]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/)?>/g)) {
    const [, closing, tag = "", attrs = "", empty] = m;
    if (closing !== undefined) {
      open.pop();
      continue;
    }
    const node: SourceNode = { tag, attrs: attributes(attrs), children: [] };
    open.at(-1)?.children.push(node);
    all.push(node);
    if (empty === undefined) open.push(node);
  }
  return all;
}

const lines = (text: string | undefined): string[] =>
  (text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");

/** What differs between the two page sources. */
interface Dialect {
  readonly shown: (n: SourceNode) => boolean;
  readonly usable: (n: SourceNode) => boolean;
  readonly field: (n: SourceNode) => boolean;
  readonly role: (n: SourceNode) => string;
  readonly texts: (n: SourceNode) => string[];
  /** Ids to name it by, the most stable first. */
  readonly ids: (n: SourceNode) => string[];
  readonly hasId: (n: SourceNode, id: string) => boolean;
  /** Lines `text:` can find it by. */
  readonly lines: (n: SourceNode) => string[];
  readonly hasLine: (n: SourceNode, line: string) => boolean;
  readonly hint: (n: SourceNode) => string | undefined;
  readonly password: (n: SourceNode) => boolean;
  readonly checked: (n: SourceNode) => boolean;
}

const ANDROID_USABLE = /(Button|EditText|CheckBox|Switch|Spinner|SeekBar|CheckedTextView)$/;
const shortId = (id: string | undefined): string => (id ?? "").replace(/^.*:id\//, "");
const androidLines = (n: SourceNode): string[] => [
  ...(n.attrs["text"] ? [n.attrs["text"]] : []),
  ...(n.attrs["content-desc"] ?? "").split("\n").filter((l) => l !== ""),
];

const ANDROID: Dialect = {
  shown: (n) => n.attrs["displayed"] !== "false",
  usable: (n) =>
    ["clickable", "long-clickable", "checkable", "scrollable"].some((a) => n.attrs[a] === "true") ||
    ANDROID_USABLE.test(n.tag),
  field: (n) => n.tag.endsWith("EditText"),
  role: (n) => n.tag.split(".").at(-1) ?? n.tag,
  texts: (n) => [...lines(n.attrs["text"]), ...lines(n.attrs["content-desc"])],
  ids: (n) => [shortId(n.attrs["resource-id"]), n.attrs["content-desc"] ?? ""],
  // The same elements `testid:` finds (appiumLocator).
  hasId: (n, id) => n.attrs["content-desc"] === id || shortId(n.attrs["resource-id"]) === id,
  lines: androidLines,
  hasLine: (n, line) => androidLines(n).includes(line),
  hint: (n) => n.attrs["hint"],
  password: (n) => n.attrs["password"] === "true",
  checked: (n) => n.attrs["checked"] === "true",
};

const IOS_USABLE =
  /^XCUIElementType(Button|TextField|SecureTextField|SearchField|TextView|Switch|Toggle|CheckBox|RadioButton|Cell|Link|Slider|Stepper|PickerWheel|DatePicker|SegmentedControl|Tab|MenuItem|Key|ScrollView|Table|CollectionView)$/;
const IOS_FIELD = /(TextField|SearchField|TextView)$/;

const IOS: Dialect = {
  shown: (n) => n.attrs["visible"] !== "false",
  usable: (n) => IOS_USABLE.test(n.tag),
  field: (n) => IOS_FIELD.test(n.tag),
  role: (n) => n.tag.replace(/^XCUIElementType/, ""),
  texts: (n) =>
    n.attrs["label"] ? lines(n.attrs["label"]) : IOS_FIELD.test(n.tag) ? lines(n.attrs["value"]) : [],
  ids: (n) => [n.attrs["name"] ?? ""],
  hasId: (n, id) => n.attrs["name"] === id,
  lines: (n) => (n.attrs["label"] ? [n.attrs["label"]] : []),
  hasLine: (n, line) => n.attrs["label"] === line || n.attrs["value"] === line,
  hint: (n) => n.attrs["placeholderValue"],
  password: (n) => n.tag.endsWith("SecureTextField"),
  checked: (n) => n.attrs["value"] === "1" && /Switch|Toggle|CheckBox/.test(n.tag),
};

/** A value the native locators take as it is: no quotes or line breaks, and short enough for a selector. */
const plain = (value: string): boolean =>
  value !== "" && value.length <= 200 && !/["\\\n]/.test(value) && !value.includes(" >> ");

/** Every text inside an element, for a row that has no label of its own. */
const innerTexts = (n: SourceNode, d: Dialect): string[] =>
  n.children.flatMap((c) => (d.shown(c) ? [...d.texts(c), ...innerTexts(c, d)] : []));

/**
 * The controls of a native screen a person can use, each with a selector that finds exactly it (REQ-EXEC-70/AC2): its
 * id or accessibility id, else a line of its text, else its position among the elements of its class. A selector is
 * given only when the first element it finds is this one. A control without a label stays in the list without one, so
 * an explorer can use it and notice that a screen reader cannot name it.
 *
 * @param xml - `getPageSource()` of UiAutomator2 (Android) or XCUITest (iOS).
 * @param platform - Which driver produced it.
 */
export function pageSourceControls(xml: string, platform: "android" | "ios"): UiControl[] {
  const d = platform === "android" ? ANDROID : IOS;
  const nodes = parse(xml);
  const selectorOf = (n: SourceNode): string => {
    const id = d.ids(n).find((v) => plain(v) && nodes.find((x) => d.hasId(x, v)) === n);
    if (id !== undefined) return `testid:${id}`;
    // A field's text changes while it is typed into.
    const line = d.field(n)
      ? undefined
      : d.lines(n).find((v) => plain(v) && nodes.find((x) => d.hasLine(x, v)) === n);
    if (line !== undefined) return `text:${line}`;
    return `xpath:(//${n.tag})[${String(nodes.filter((x) => x.tag === n.tag).indexOf(n) + 1)}]`;
  };
  return nodes
    .filter((n) => d.shown(n) && d.usable(n))
    .map((n) => {
      const scrollable = n.attrs["scrollable"] === "true" || /(ScrollView|Table|CollectionView)$/.test(n.tag);
      const own = d.texts(n);
      const texts = [...new Set(own.length > 0 || scrollable ? own : innerTexts(n, d))];
      const hint = d.hint(n);
      return {
        selector: selectorOf(n),
        role: d.role(n),
        ...(texts.length > 0 ? { label: texts.join(" / ").slice(0, 160) } : {}),
        ...(hint ? { hint } : {}),
        ...(d.password(n) ? { password: true } : {}),
        ...(scrollable ? { scrollable: true } : {}),
        ...(n.attrs["enabled"] === "false" ? { disabled: true } : {}),
        ...(d.checked(n) ? { checked: true } : {}),
      };
    });
}
