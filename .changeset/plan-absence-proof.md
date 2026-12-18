---
"@qajitsu/verifier": patch
"@qajitsu/agents": patch
---

A plan may expect an element to be gone when an earlier step of the same case expects it to be there, and the planner is told so. Expected absences that nothing proves now also block for texts and labels of a native app (also when its code has element ids), and for web cases when no page was recorded and the code has no element ids: plan again with `--snapshot`, or approve with `--confirm-placeholders`. The ids of Android's window (`android:id/content`) no longer count as elements of the app; the ids of Android's dialogs do.
