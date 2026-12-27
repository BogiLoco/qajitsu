import { describe, expect, it } from "vitest";
import { pageSourceControls } from "./controls.js";

const view = (cls: string, attrs: string, inner?: string): string =>
  `<${cls} class="${cls}" enabled="true" displayed="true" ${attrs}${inner === undefined ? "/>" : `>${inner}</${cls}>`}`;
const android = (...views: string[]): string =>
  `<?xml version="1.0"?><hierarchy class="hierarchy">${view("android.widget.FrameLayout", 'text=""', views.join(""))}</hierarchy>`;

describe("controls of a native screen (REQ-EXEC-70)", () => {
  it("REQ-EXEC-70/AC2: Android: an id wins over the label, then a text line, and texts nobody can use are left out", () => {
    const xml = android(
      view("android.view.View", 'text="" content-desc="16 trainings" clickable="false"'),
      view(
        "android.widget.Button",
        'text="" content-desc="Family&#10;Tab 2 of 3" resource-id="tab-family" clickable="true"',
      ),
      view(
        "android.widget.Button",
        'text="Pay &amp; go" resource-id="dev.shop:id/pay" clickable="true" enabled="false"'.replace(
          ' enabled="false"',
          "",
        ),
      ),
      // A Flutter button without its tap action in the accessibility tree is still a button.
      view("android.widget.Button", 'text="" content-desc="Profile: Tim. Tap to change." clickable="false"'),
      view("android.view.View", 'text="" content-desc="For free&#10;City stadium" clickable="true"'),
      view("android.widget.ScrollView", 'text="" scrollable="true"', ""),
    );
    expect(pageSourceControls(xml, "android")).toEqual([
      { selector: "testid:tab-family", role: "Button", label: "Family / Tab 2 of 3" },
      { selector: "testid:pay", role: "Button", label: "Pay & go" },
      {
        selector: "testid:Profile: Tim. Tap to change.",
        role: "Button",
        label: "Profile: Tim. Tap to change.",
      },
      { selector: "text:For free", role: "View", label: "For free / City stadium" },
      { selector: "xpath:(//android.widget.ScrollView)[1]", role: "ScrollView", scrollable: true },
    ]);
  });

  it("REQ-EXEC-70/AC2: Android: a repeated label and a control without one get their position, a field its hint, a row the text inside it", () => {
    const xml = android(
      view("android.widget.Button", 'text="Add" clickable="true"'),
      view("android.widget.Button", 'text="Add" clickable="true"'),
      view("android.widget.ImageButton", 'text="" clickable="true"'),
      view("android.widget.EditText", 'text="tim@example.com" hint="E-mail" clickable="true"'),
      view("android.widget.EditText", 'text="" hint="Password" password="true" clickable="true"'),
      view(
        "android.widget.LinearLayout",
        'text="" clickable="true"',
        view("android.widget.TextView", 'text="Ball"') + view("android.widget.TextView", 'text="12.00"'),
      ),
      view("android.widget.Button", 'text="Gone" clickable="true"').replace(
        'displayed="true"',
        'displayed="false"',
      ),
    );
    expect(pageSourceControls(xml, "android")).toEqual([
      { selector: "text:Add", role: "Button", label: "Add" },
      { selector: "xpath:(//android.widget.Button)[2]", role: "Button", label: "Add" },
      { selector: "xpath:(//android.widget.ImageButton)[1]", role: "ImageButton" },
      // Its text changes while it is typed into, so it is never the selector.
      {
        selector: "xpath:(//android.widget.EditText)[1]",
        role: "EditText",
        label: "tim@example.com",
        hint: "E-mail",
      },
      {
        selector: "xpath:(//android.widget.EditText)[2]",
        role: "EditText",
        hint: "Password",
        password: true,
      },
      { selector: "xpath:(//android.widget.LinearLayout)[1]", role: "LinearLayout", label: "Ball / 12.00" },
    ]);
  });

  it("REQ-EXEC-70/AC2: a disabled or checked control says so, and text with quotes or > does not break the list", () => {
    const xml = `<hierarchy><android.widget.Switch class="android.widget.Switch" text="Say &quot;hi&quot; > now" clickable="true" enabled="false" checked="true" displayed="true"/></hierarchy>`;
    expect(pageSourceControls(xml, "android")).toEqual([
      {
        selector: "xpath:(//android.widget.Switch)[1]",
        role: "Switch",
        label: 'Say "hi" > now',
        disabled: true,
        checked: true,
      },
    ]);
  });

  it("REQ-EXEC-70/AC2: iOS: identifier, label or position; static texts are left out", () => {
    const el = (type: string, attrs: string): string =>
      `<XCUIElementType${type} type="XCUIElementType${type}" enabled="true" visible="true" ${attrs}/>`;
    const xml = `<AppiumAUT>${[
      el("StaticText", 'name="Cart" label="Cart"'),
      el("Button", 'name="add-item" label="Add item"'),
      el("Button", 'label="Pay"'),
      el("Button", ""),
      el("SecureTextField", 'value="Password" placeholderValue="Password"'),
      el("Switch", 'name="terms" label="Terms" value="1"'),
      el("Button", 'name="gone"').replace('visible="true"', 'visible="false"'),
    ].join("")}</AppiumAUT>`;
    expect(pageSourceControls(xml, "ios")).toEqual([
      { selector: "testid:add-item", role: "Button", label: "Add item" },
      { selector: "text:Pay", role: "Button", label: "Pay" },
      { selector: "xpath:(//XCUIElementTypeButton)[3]", role: "Button" },
      {
        selector: "xpath:(//XCUIElementTypeSecureTextField)[1]",
        role: "SecureTextField",
        label: "Password",
        hint: "Password",
        password: true,
      },
      { selector: "testid:terms", role: "Switch", label: "Terms", checked: true },
    ]);
  });
});
