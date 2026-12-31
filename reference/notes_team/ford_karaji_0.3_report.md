# Ford Tool_Karaji 0.3: what was built, checked and left open (26 December 2026)

Package for the owner: `FordToolKaraji-source.zip` (Android Studio project). **The code is NOT in this project yet:** saving it here was refused. The owner has it as `FordToolKaraji-source.zip` and `FordToolKaraji_from_1.3.patch` (commit 8da568b) and can add the patch file to the project. With it, 0.3 rebuilds from Ford Tool 1.3 (bundle plus its two patches; tested).
**Not built with Android, not tried on a phone or the real car.** Tested on a PC with simulated cars, some with the real Escape's own replies.

## What it is
Second app beside Ford Tool: `com.fordtool.karaji`, own icon colour and data. 0.3 was read only; since 0.4 it has a locked Mechanic mode that can clear codes (see `team/ford_karaji_0.4_report.md`). Ford Tool 1.3 is unchanged.
**Karaji's own code is not in this project (only its reports).** Costs, Fuel check, Sensors and import were written new for the Escape from those reports. The look follows Ford Tool; Karaji's design files were not available, so the screens will not be identical to Karaji's.

- Tabs Home, Costs, Car check, Sensors; "More" as three dots at the top.
- Costs: as described for Karaji 0.1 to 0.3 (JOD, notes, history, months, km/L after 6 full tanks, oil 8,000 km or 6 months, copy in Downloads, restore). Odometer in miles by default, can be changed.
- Fuel check: this car may not report the measured mixture; then the ideal one is used. Not known yet whether it gives air flow.
- Sensors: ranges from Ford's own OBD document for hybrids (2008 model year), owners' figures marked as such, otherwise "Normal range not known". Nothing from Toyota.
- Full read with "Share this full read". Import of a Ford Tool Share data zip, with its warnings.

## Ford fixes (list of real_car_test_1_escape2007.md)
1. Module average: the byte that lies between lowest and highest is used (real reply: 29 C instead of 2 C). 2. P0457 known. 3. Trip report says when the engine never gets warm (under 70 C after 8 minutes running, our limit). 4. Fuel correction from 12 % on the check page. 5. 22A914 no longer asked after two refusals. 6. Codes at the end: a second Stop no longer cancels the read, and the reason is written down. Whether that was the cause on the real car is not known.
The mechanic's codes (P0A1F, P1A0F, P1A10, P0AA7, B1600) are found on a simulated car.

## Safety decisions
- P0A1F alone is now "Do not drive" (was "Garage now").
- A serious warning is kept per car, on Home and in a strip on every page. Codes go away only with "It was repaired".

## Checks
QA and critic worked separately: both NO twice, then both YES. Found and fixed: an incomplete check removed a warning; one warning slot for all cars; import and full read lost warnings; a full phone stopped the check; a damaged cost file plus full phone could lose all costs; lost drafts.
Final: 74 new checks, 69 screen checks, all older Ford suites, 212,180 cost and fuel figures equal to an independent calculation. Against 1.3 over 4,328 code sets: milder only for P0457 (loose fuel cap).

## Open
Costs of whom (owner or friend) and miles or km: defaults can be changed in Cost settings. Whether MAF exists on this car. Speed of one live round (trips took about 5 s per sample). Real build and phone.

## First test: in HOW_TO_BUILD.txt in the zip. The car stays parked.
