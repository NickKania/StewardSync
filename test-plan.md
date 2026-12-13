# StewardSync browser smoke test

Use this plan to test one incident from filing through publication in a disposable local deployment. Use the browser for report, review and ruling changes so the test exercises the forms, navigation, permissions and database together.

## Start and stage

1. Run `nvm use 20`, install dependencies with `bun install` if needed, then run `bun run test-mode:local` and keep it running. On Windows use WSL. Open the exact loopback URL the launcher prints and wait for “Local Convex is ready.” See [local test mode](docs/LOCAL_TEST_MODE.md) for launcher troubleshooting.
2. Use a fresh browser tab. On the test-mode page stage `review_workflow` and `race_ban_review` with distinct run-specific scenario IDs. The first supplies the championship used for the ticket. The second supplies both a requestable penalty and an open race review. Record the series names and manifest links. Automation can use the supported browser bridge:

   ```js
   const t = window.__STEWARDSYNC_TEST_MODE__;
   const run = 'smoke-' + Date.now();
   for (const scenario of ['review_workflow', 'race_ban_review']) {
     const m = await t.stageScenario({ scenario, scenarioId: run + '-' + scenario, resetScenario: false });
     console.log(scenario, m.links);
   }
   await t.loginAs('driver');
   ```

3. Confirm the fixture name and role in the header after every switch. Use Local test in the header or the bridge. Record the commit, run IDs, roles and ticket number. Wait for the expected heading and populated rows or an explicit empty state on each page.

## Exercise a single ticket

| Step | Browser action | Pass condition |
| --- | --- | --- |
| File | As Driver, open New Report. Choose the review-workflow series, Brands Hatch, Race 1, lap 2, turn 3. Search for and select #22. Enter a unique description containing the run ID and submit. | My Reports shows the new ticket as Pending. Save its detail URL. |
| First review | As Steward, open that ticket in Review Queue. Confirm the original description. Add review notes, select 5s Time Penalty, keep #22 at fault, leave Self Report off, and submit alone. | Queue shows one review. My Reviews contains the ticket. |
| Second review | As Second steward, review the same ticket independently. Confirm the first assessment is visible and submit the same penalty against #22. | Ticket moves to Ready for Finalization with two reviews and Reviewed status. |
| Publish | As Head steward, open that ticket from Finalization Queue. Verify both steward names, select the five-second penalty and #22, add official notes and finalize. Reload the detail URL. | Finalized status persists with the correct finalizer, notes, incident, two distinct reviewers, 5s and 2 license points. Ticket leaves the finalization queue and appears in All Finalized Reports. |
| Reconcile | As League manager, select the review-workflow series and Brands Hatch in Statistics. As Second driver, open Driver Dashboard. | Event Rundown shows the same ticket, lap, turn, driver, seconds and points. Time Penalty Summary shows #22 with 5s in Race 1. Series Overview shows 4 points and the qualifying ban (2 seeded points plus 2 new). Driver Dashboard lists the new ruling and the earlier seeded penalty. |

## Intelligent Self-Report Auto-Detection

Stage a fresh `review_workflow` scenario in Local Test Mode. Use the seeded pending report at Brands Hatch and ready-to-finalize report at Silverstone. Both are Race 1, lap 2, turn 3, filed by #11 against #22. Record the event and report IDs from the scenario manifest.

1. Sign in as Steward, open the Brands Hatch event at `/events/:id`, and choose **Paste / Test Messages** under **Self-report detection**. Paste the following into **Discord self-report text**, leave the optional author ID and message link blank, and select **Analyze Messages**.

   ```text
   Your Name & Car Number: <@test-mode-driver_2> #22
   Name & Car Number of Other Driver: <@test-mode-driver> #11
   Race and Race Number: Brands Hatch Race 1
   Lap Number and Location: Lap 2 Turn 3
   Description of Incident: I caused contact while racing side by side through the corner.
   ```

2. Verify one parsed report and one candidate for the seeded pending ticket. Confirm #22 appears as Reporting Driver and #11 as Involved Parties. Check Race 1, lap 2, turn 3, the confidence and match reason, and the **Deterministic** badge. Remove the race number and analyze again. Confirm **Race unconfirmed**, a session warning, and manual **Confirm Race 1 and link**. Restore the race number, then paste the full block twice with different descriptions, such as “I locked the brakes.” and “I missed my braking point.” Confirm both candidates require review due to competing assignments and **Auto-Link Matches** is absent.
3. Restore the single original block and analyze again. Select **Link** on the pending ticket. Open `/reports/:id` and `/reviews/:reportId` for that ticket as Steward. Confirm the **Linked self-report** banner shows the excerpt, reason and confidence. If testing the optional message link, paste a valid Discord message URL in the form before scanning and verify the banner shows **Open Discord message**.
4. Sign in as Driver (#11) and open the same ticket through **My Reports**. Confirm the Discord evidence banner is absent. Switch back to Steward, select **Unlink** on the pending ticket's banner, and reload. Verify the banner is gone and a fresh review opens with **Self Report** off, as it was before linking.
5. As Head steward, open the Silverstone event and paste the same original message with `Silverstone Race 1` replacing `Brands Hatch Race 1`. Analyze and select **Auto-Link Matches (1)**. Confirm the candidate is marked linked to the seeded ready-to-finalize ticket. Open `/finalize/:reportId` and verify the evidence banner and the prefilled **Self Report** checkbox.
6. Keep #22 at fault, apply the seeded **5s Time Penalty**, and finalize. In **Event Rundown**, select the fixture series and Silverstone and verify the ticket shows 3 seconds and 1 license point after the configured self-report reductions. Reopen the finalized report as Head steward and confirm the evidence banner is present and **Unlink** is absent. Reset the scenario when finished.

## Cover the remaining pages

Use real IDs from the fixture manifests, ticket and linked rows. Reconcile this inventory against [the router](src/app/app.routes.ts) when routes change. Check page contents as well as the resolved URL.

| Area | Routes and checks |
| --- | --- |
| Entry and access | Signed out, open `/reports/new` and verify redirection to `/login`. Open Local Test Mode from login. Check `/dev-login` only when enabled (otherwise expect wildcard fallback). Visit `/auth/callback` without a code in a disposable tab and verify the missing-code error. Live Discord authorization is a separate integration test. As Driver, verify `/admin/users` is guarded. Check `/` and an unknown path resolve to the dashboard when signed in. |
| Dashboards | Open `/driver-dashboard` with a linked driver. Open `/staff-dashboard` as Steward, Head steward, Event manager and League manager. Match steward pending/finalized counts to report lists. Check head steward finalization work and manager penalty and race-review lists. Latest-event cards describe the latest round, which can differ from the ticket's event. |
| Reports | Visit `/reports`, `/reports/my`, `/reports/finalized`, `/reports/all` (manager), `/reports/new`, `/reports/:id` and `/reports/:id/edit` (league manager). Open the finalized ticket. Check the edit form indicates locked fields and leave without saving. |
| Reviews | Visit `/reviews`, `/reviews/queue`, `/reviews/my-reviews`, `/reviews/:reportId`, `/reviews/steward-incident`, `/reviews/search`, `/reviews/finalization`, `/finalize` and `/finalize/:reportId`. Use steward identities for their own reviews and Head steward for search/finalization. Wait for search results to settle. |
| Directory and events | As League manager, visit `/drivers`, `/drivers/:id` and `/drivers/user/:userId`. Compare the grouped counts and history with the linked series profiles. Open `/events` and `/events/:id` and confirm series, track and sessions. |
| Statistics and admin | Follow `/statistics` to `/statistics/event-rundown`. Exercise filters there and on `/statistics/time-penalty-summary` and `/statistics/series-overview`. Visit `/admin/series`, `/admin/series/:seriesId/penalties`, and `/admin/users` as League manager and verify the seeded series table, series penalties page, and fixture roles. |
| Race reviews | Use Second driver's dashboard request link for `/race-reviews/request/:driverSeriesPenaltyId` and verify the driver and availability fields. Use Head steward or League manager for `/race-reviews/:id` and check the existing request, threshold and scheduling state. |

## Series Management Table & Series Penalties Page

Stage `race_ban_review` and a custom scenario with at least one upcoming future event (for example Round 1 in the past and Round 2 in the future) plus signed-up drivers.

1. Sign in as League manager (or Event manager) and open `/admin/series`. Confirm the page renders a table (`[data-testid="series-management-table"]`) with columns **Series**, **Start / End Dates**, **Next Event**, **Signed Up Drivers**, **Links**, and **Actions**.
2. Verify **Start / End Dates** displays each series's first-to-last event date range and event count, **Next Event** links directly to `/events/:id` for a series with an upcoming round (and shows **No upcoming events** with **View schedule** for a series whose events are in the past), and **Signed Up Drivers** displays the active driver count linking to `/drivers?series=:seriesId`.
3. Click the **Signed Up Drivers** link and confirm `/drivers` opens filtered to that series. Return to `/admin/series`, click the **Next Event** link on the series with an upcoming round, and confirm `/events/:id` opens for that round.
4. Return to `/admin/series` and expand a series row via its chevron toggle. Confirm the inline configuration panel opens with Penalties, Series Penalties, and Driver Classes, then collapse it.
5. Click **Series Penalties** on the `race_ban_review` series row and confirm `/admin/series/:seriesId/penalties` opens showing Active Driver Series Penalties, Series Penalty Rules & Thresholds, and Incident Penalties, with working links back to `/admin/series`, `/statistics/series-overview?series=:seriesId`, and `/drivers?series=:seriesId`.
6. Return to `/admin/series`, click **Statistics** on a series row, and confirm `/statistics/series-overview?series=:seriesId` opens with that series pre-selected and its license points/penalties loaded. Verify Driver cannot access `/admin/series` or `/admin/series/:seriesId/penalties`.

## Record and clean up

Record failed assertions with the role, route, selected fixture, expected value and observed value. Distinguish unavailable features from failures. Sign out, reload a protected page, and confirm it returns to login. Reset each owned scenario by ID on the test-mode page or via the bridge. Verify the scenarios disappeared. Close the test tab and stop the launcher with Ctrl+C.

## Reference run · November 24, 2026

At commit `1f19ed3`, ticket **10** passed the full browser lifecycle. Both reviews and the final decision survived navigation. Event Rundown showed ticket 10 against #22 for 5s and 2 points. Time Penalty Summary, Series Overview and the driver's dashboard agreed. The steward dashboard showed 10 reports, including 6 finalized, and the finalization queue showed one remaining ready ticket.

**Failed check:** The grouped profile for [TEST] Driver showed 0 reports filed, 0 against and 0 finalized. The linked #11 race-ban series profile showed 8 filed, 2 against and 2 finalized. The grouped page itself listed two finalized penalties. Reopening the grouped page reproduced the discrepancy.

Local fixture sign-in and sign-out were exercised. Dev login was disabled. The Discord callback returned the missing-code error; live Discord OAuth and external notifications were outside this local run. Both staged scenarios were reset.
