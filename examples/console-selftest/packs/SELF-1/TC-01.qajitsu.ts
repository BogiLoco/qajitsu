import type { CaseContext } from "@qajitsu/steps";

export const caseId = "TC-01";

export async function run({ step, verify, plan, ui }: CaseContext): Promise<void> {
  await step("S1", async () => {
    await ui.as("user:console-owner");
    await ui.goto("/p/demo/t/DEMO-1");
    verify("S1", "texts.0", undefined, plan.expect("TC-01.S1.texts.0"));
  });
  await step("S2", async () => {
    await ui.fill("label:Ref", "app=main");
    await ui.click("role:button:Fetch");
    await ui.waitFor("text:ended (exit 0)");
    verify("S2", "texts.0", undefined, plan.expect("TC-01.S2.texts.0"));
    verify("S2", "texts.1", undefined, plan.expect("TC-01.S2.texts.1"));
  });
}
