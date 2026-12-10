import type { CaseContext } from "@qajitsu/steps";

export const caseId = "TC-01";

export async function run({ step, verify, plan, ui }: CaseContext): Promise<void> {
  await step("S1", async () => {
    await ui.as("user:console-owner");
    await ui.goto("/p/demo/t/DEMO-1");
    await ui.waitFor("role:heading:Pipeline");
    verify("S1", "texts.0", undefined, plan.expect("TC-01.S1.texts.0"));
    await ui.waitFor("role:list >> has-text:publish");
    verify("S1", "texts.1", undefined, plan.expect("TC-01.S1.texts.1"));
  });
  await step("S2", async () => {
    await ui.waitFor("text:Next:");
    verify("S2", "texts.0", undefined, plan.expect("TC-01.S2.texts.0"));
  });
}
