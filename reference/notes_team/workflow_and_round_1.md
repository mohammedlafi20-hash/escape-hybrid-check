# Team workflow and round 1 (Prius 2.8), 2026-12-23

## Roles (AI roles, asked for by the owner)
| Role | Job |
|---|---|
| CEO | One goal per round, says no to extras, decides, reports to the owner |
| CTO | Checks each fault in the code first, writes the plan |
| Critical thinker | Tries to prove findings and code wrong |
| Software engineer | The only one who builds |
| QA tester | Own tests, written without seeing the code, on the car's real replies |
| Data scientist | Numbers from the raw files, blind to earlier results |
| 2008 Prius specialist | Toyota rules, texts, mechanic steps |
| Test user | Sees only the screens (owner and garage mechanic) |
| 2007 Ford Escape specialist | Which fixes the Ford app needs |

Order: goal, facts (blind), plan, build, separate checks, fix, final check, report, the owner decides. The strictest reviewer wins on safety.
Small fixes need only 3 or 4 roles: the full team uses a lot of the usage limit.

## Round 1 result
- Leak: likely, not confirmed. One 11-minute episode on 12-23 plus P0AA6 526 / 612 on 12-21. Details in android/real_car_test_1_prius2008.md.
- Hybrid Diag 2.8 built, see android/review_findings.md. The owner built it in Android Studio and it runs on his phone (2026-12-24 00:34, screenshot of Home). Not connected to the car yet.
- Driving rule for the owner until a hybrid technician has tested the battery area: do not switch the car off anywhere it would be dangerous or hard to be stuck; no clearing; no orange cables.

## Phone check for 2.8 (owner)
1. DONE 2026-12-24: Home shows the red card before connecting, with 25 of 299 readings and P0AA6 of 21 Dec, as planned. The old recordings were kept and read.
2. Fault codes in READY: "Remembered from earlier" is there, and no amber line for 7E2 or 7E3.
3. At the end of a trip tap Stop twice: the codes at the end are still listed.
4. "Repaired: forget old results": open it, do NOT confirm. Check that the text fits the screen.
5. Share the zip.

## Known small things left in 2.8
- The red Home card is one long paragraph on the phone (12 lines): put the driving advice first and in short lines, details behind a tap.
- After "forget", another serious finding of the last check leaves the card until "Check again".
- The card can name the same note twice.
- If the battery question at connect is lost three times and there are no notes yet, P0AA6 shows without "do not drive".

## Ford Tool, next round
The Ford specialist could not open the Ford source, so this is a list to check, not findings: codes at the end of a trip lost after a second Stop; lost own-code or pending list shown as "no codes";
12-hour expiry of notes on a car without VIN; self-tests 0 / 0 / 0 shown as PASS; stale reply after Stop. Do not copy: insulation value 21C4, INF numbers, 21E1.
Open question for the owner: is the 2007 Escape the hybrid? Most needed: one full read of that car.
