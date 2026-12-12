import type { CaseContext } from "@qajitsu/steps";

export const caseId = "TC-01";

export async function run({ step, verify, plan, ui }: CaseContext): Promise<void> {
  await step("S1", async () => {
    await ui.as("user:console-owner");
    await ui.goto("/p/demo/t/DEMO-21");
    await ui.click("role:button:Preview the results to publish");
    await ui.waitFor("role:button:Do not publish");
    verify("S1", "texts.0", undefined, plan.expect("TC-01.S1.texts.0"));
  });
  await step("S2", async () => {
    await ui.click("role:button:Do not publish");
    await ui.waitFor("role:cell:failed (exit 2)");
    verify("S2", "texts.0", undefined, plan.expect("TC-01.S2.texts.0"));
  });
}
