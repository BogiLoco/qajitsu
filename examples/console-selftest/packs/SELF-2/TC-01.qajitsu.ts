import type { CaseContext } from "@qajitsu/steps";

export const caseId = "TC-01";

export async function run({ step, verify, plan, ui }: CaseContext): Promise<void> {
  await step("S1", async () => {
    await ui.as("user:console-owner");
    await ui.goto("/p/demo/t/DEMO-1");
    await ui.click("role:button:Plan");
    await ui.waitFor("role:cell:running");
    verify("S1", "texts.0", undefined, plan.expect("TC-01.S1.texts.0"));
  });
  await step("S2", async () => {
    await ui.click("role:button:Cancel");
    // The state cell of the job page (the job tray names the state too).
    await ui.waitFor("role:cell:interrupted (its process is gone)");
    verify("S2", "texts.0", undefined, plan.expect("TC-01.S2.texts.0"));
  });
}
