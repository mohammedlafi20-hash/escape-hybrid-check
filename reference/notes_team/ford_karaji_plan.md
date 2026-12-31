# Ford Tool Karaji: plan (26 December 2026; built the same day, see `team/ford_karaji_0.3_report.md`, which wins where the two differ)

Owner's wish (26 December): bring the Karaji 0.3 updates into Ford Tool, name it "Ford Tool Karaji", work as the team.
Read from the request: "fourth tool" = Ford Tool, "Karachi" = Karaji.

## Goal
A second app beside Ford Tool on the same phone (own name, own identity, own data), as Karaji was beside Hybrid Diag. Ford Tool stays as it is.

## In
1. Karaji design: Home, Costs, Car check, Sensors; "More" as an icon at the top.
2. Costs as in Karaji 0.3, including Fuel check, backup and restore.
3. Car check: the Ford Tool 1.3 engine, read only (no clearing), as in Karaji.
4. Sensors: only what the Escape gives. Reading, normal range, when it counts. No good / bad. No trusted source: "Normal range not known". Live only while standing.
5. Full read with "Share this full read".
6. Ford fixes still open (ford/real_car_test_1_escape2007.md, "Still open for 1.4"), with the mechanic's P0AA7, P1A0F and P1A10 as test cases.

## Not to copy from the Prius
Leak line and P0AA6 texts, insulation value 21C4, INF numbers, 21E1, Toyota normal ranges, 7B0/7E2 addresses and requests.

## Safety
The car has P0A1F stored: urgent warnings stay on Home and on every page. All tests of the new app are parked. No test drives.

## Order
| Step | Who | Done when |
|---|---|---|
| 1. Sources on the desk | CTO | Ford Tool 1.3 rebuilt from the project files |
| 2. Facts: readings and ranges of the Escape | Ford specialist, data scientist | every line has a source or says not known |
| 3. Contract between engine and screens | CTO | compiles |
| 4. Build | software engineer | compiles against stand-ins, old Ford tests pass |
| 5. Separate checks | QA, critical thinker, test user | serious findings fixed |
| 6. Package (Android Studio project) | CEO | name and identity differ from Ford Tool |

## Sources
Ford Tool 1.3 rebuilds correctly from the project files (bundle plus two patches). The project holds Karaji's reports only, not its code, so those parts were written new.
No Android build is possible here: the first real build is the owner's.

## Open for the owner (not blocking)
Whose costs does Costs hold on the Escape, the owner's or the friend's, and is the odometer in km or miles?
