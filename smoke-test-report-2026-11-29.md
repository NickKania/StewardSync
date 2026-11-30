# Recorded StewardSync smoke test · November 29, 2026

**Result:** The complete report lifecycle passed. One discrepancy reproduced on the grouped driver profile. [Watch the continuous browser recording](screenshots/smoke-test-2026-11-29.mp4) or [repeat the test](test-plan.md).

The recording starts at the signed-out login page and ends there after cleanup. It ran at about 9:12 p.m. Eastern on commit `1f19ed3`, using Node 20.20.2, an incognito browser tab and a fresh local Convex deployment. Fixture setup and identity switches used the local test bridge. Report filing, reviews and publication used the application forms. The test ticket is **#10**, report ID `k579eapchk1nw07vkh871dp4pd8k6aaq`. Look for **Video smoke 2026-11-29: contact at turn 3** to distinguish it from the seeded incidents.

| Video time | Action | What to verify |
| --- | --- | --- |
| 0:00–0:11 | Open login and Local Test Mode. Stage review-workflow and race-ban fixtures. Sign in as Driver. | The header changes to [TEST] Driver and the driver dashboard loads. |
| 0:11–0:24 | File against #22 at Brands Hatch, Race 1, lap 2, turn 3. | My Reports shows #10 Pending. Pause at 0:15 for the new row. |
| 0:24–0:33 | Steward and Second steward each open #10 and submit a separate 5s recommendation. | The first review leaves the ticket pending. The second moves it to Ready for Finalization with two reviews. |
| 0:33–0:52 | Head steward opens the finalization queue, checks both reviews and publishes the ruling. Reopen the detail URL. | The reloaded detail shows Finalized, [TEST] Head Steward, #22, 5s, 2 license points and two named reviews. Official notes read “Video smoke ruling confirmed”. |
| 0:52–1:01 | League manager filters all three statistics pages to the review-workflow series or event. | Event Rundown shows #10 at lap 2, turn 3. Time Penalty Summary gives #22 5s in Race 1. Series Overview gives #22 4 total points and a qualifying ban, including 2 points from a seeded ruling. |
| 1:01–1:06 | Second driver checks the dashboard, opens the race-ban request, then visits User Management and an unknown URL. | Dashboard includes #10 with 2 points and 5s. The request form is for #22. Both restricted and unknown destinations return the driver to the dashboard. |
| 1:06–1:23 | Visit staff dashboards as steward, head steward, event manager and league manager. Open My Reviews as the submitting steward. | Steward dashboard shows 10 total, 2 pending, 1 under review and 6 finalized. The head steward sees finalization work. Managers see event status and race-review work. |
| 1:23–1:31 | Visit root, report lists, finalized edit, review queue, search, steward incident and the finalization redirect. | Root resolves to the driver dashboard. The reports and reviews parent routes open their default tabs. The finalized edit page identifies locked fields. |
| 1:31–1:38 | Open Events, Brands Hatch detail, Drivers, the #11 series profile, then its grouped user profile. | **Failed comparison.** Pause at 1:36: the series profile shows 8 filed, 2 against, 0 pending, 2 finalized. Advance to the grouped profile: all four counters show 0 for the linked user. |
| 1:38–1:41 | Open User Management, Series Management and the existing race-ban review as League manager. | The admin pages render for the manager. The race-review detail shows the open request. |
| 1:41–end | Sign out, revisit the protected filing page, try disabled dev login, exercise the callback without a code, reset both fixtures and return to login. | Protected filing and dev login resolve to login. The callback stored “No authorization code received”. After reset the bridge returned zero scenarios. These last two values were read programmatically. |

This run covered local fixture authentication. Live Discord OAuth and external notifications were outside its scope. Resetting the scenarios removed the ticket; the video preserves the evidence. To reproduce the failed comparison, stage both scenarios and compare the race-ban series profile for Test Driver 11 with its linked user profile using the league manager identity.

**Recording verification:** H.264 MP4, 2560 × 1600, 1 minute 52.76 seconds. SHA-256: `1d3d05f57b83d5042bf365f5c8ed31ca81847ad0d71a9413c8adafaf6b898d2d`.
