import type { CaseContext } from "@qajitsu/steps";

export const caseId = "TC-01";

export async function run({ step, verify, plan, ui }: CaseContext): Promise<void> {
  await step("S1", async () => {
    await ui.as("user:console-owner");
    await ui.goto("/p/demo/t/DEMO-21");
    await ui.click("role:button:Run the approved plan");
    await ui.waitFor("role:link:Live view of the run");
    verify("S1", "texts.0", undefined, plan.expect("TC-01.S1.texts.0"));
    await ui.click("role:link:Live view of the run");
  });
  await step("S2", async () => {
    await ui.waitFor("text:live updates on");
    verify("S2", "texts.0", undefined, plan.expect("TC-01.S2.texts.0"));
  });
  await step("S3", async () => {
    await ui.waitFor("text:finished");
    verify("S3", "texts.0", undefined, plan.expect("TC-01.S3.texts.0"));
    await ui.waitFor("role:row >> has-text:TC-01 >> role:cell:PASSED");
    verify("S3", "texts.1", undefined, plan.expect("TC-01.S3.texts.1"));
  });
}
