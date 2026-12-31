# Karaji 0.1: what was built, checked and left open (24 December 2026)

Plan and responsibilities: `team/karaji_prototype_plan.md`. Package for the owner: `Karaji-source.zip` (Android Studio project), source commit 2a24c67 in the team workspace (`karaji/release`).
**Status: source delivered. No real Android build and no phone run yet: the first real test is the owner's phone.**

## What is in it
- Second app beside Hybrid Diag: `com.karaji.prototype`, provider `com.karaji.prototype.share`, own icon and folders (Downloads/Karaji for diagnosis zips, Downloads/Karaji costs for cost copies). Hybrid Diag is `com.hybriddiag.gen2` and was not changed.
- Costs: fill-up, oil change, service, repair, wash, insurance and licence, other; exact amounts in JOD (3 decimals), a note on every entry, edit, delete, undo, history with search and filter, totals per type and period, month bars, km/L (newest 5 stretches between full tanks; needs 6 full tanks), money per km, next oil change (default 8,000 km or 6 months, whichever is first), copy and restore.
- Car check: engine of 2.8 unchanged (27 files compared), read only. Mechanic mode is switched off.
- Brings recordings and the leak warning from a Hybrid Diag Share data zip.
- Not in 0.1: import from Drivvo, phone notifications, distance counter 01 31.

## Gates
| Gate | Result |
|---|---|
| G0 plan | passed |
| G1 contract and design | passed: 12 screens in words, 46 pictures, contract compiles |
| G2 joined app | passed: backend and frontend joined, engine unchanged |
| G3 checks | stopped twice, then passed |
| G4 package | zip unpacked and compared again, compiles against stand-ins, signing key inside |

## What the checkers found (all fixed)
- QA, backend: a fuel refund became a cost when only its note was edited; no way out of an unreadable file; deleted entries counted as "already here"; oil "soon" became "fine" the next day; 6 small ones.
- Critical thinker, first NO: leak warning missing on Home when a question was open at the start; green possible for a car without its own history.
- QA, joined app: a wrong car profile hid the leak warning; two draft errors; 7 small ones (one left, J8).
- Critical thinker, second NO: "Garage now" could stand above "Do not drive" with warnings in two car folders. Fixed by the CEO; the critic's own random test went from 173 cases to the 3 he had accepted. The critic did not look again himself (he said it was not needed if that test passes).
- Test user (from pictures): action first in the red card, one drive advice, honest line about Drivvo, faster way to the entries of a type.

## Totals on the final version
25 test suites, 0 failed. 43,567 cost figures equal to independent sums (round 1). 640 forced stops during use, no confirmed entry lost. About 7,000 random taps on two versions, no crash.

## Final QA test of the delivered zip (24 December, 14:00): install YES
On a PC with a simulated car; no Android Studio build, no phone.
- Passed: package equals 2a24c67; leak warning in 12 combinations of profile, folder and VIN and on 23 pages; complete checks by taps with the right and wrong profile, no false green; 44,248 sums; 120 forced stops, no confirmed entry lost; 25 suites; 435 screen checks; about 2,300 random taps. Hybrid Diag 2.8 unchanged.
- D1 (important, not proven on the real car): after a lost adapter connection a trip may not continue by itself on a car without VIN. `reconnectAndContinue` sends `0100` to the unit asked last (7E3). The part recorded so far is saved. The same lines are in Hybrid Diag 2.8. Proposal: address 7E0 first, in both apps. With version 2.1 the real car did continue on 21 December.
- Small, open: D2 and D3 build guide (first page, where Connect is, folder depth); D4 History text overlaps at 160 % text on a small phone and 200 % on a phone of the owner's size; D5 no "no codes found" sentence with the profile Other Toyota; D6 a finding shown twice on Home with two car folders; D7 "it is can be worse" in the P0AA6 text (also 2.8); D8 the strip names only the strictest finding (by rule).

## Rule for later versions
A warning known anywhere in the app is on Home and in the strip on every page, unless the owner removed it as repaired or a complete check cleared it by the 2.8 rules. "Do not drive" stands above "Garage now".

## Known limits
- N2: a leak code found on a car that is not set as a Prius cannot be removed later. Do not check a friend's hybrid with Karaji 0.1.
- History opened from "This month" shows all dates (it says so).
- Very small phone with 200 % text: the amount field of "Other entry" is below the edge.
- The cost copy in Downloads is a plain text file with amounts and notes.
- `app/karaji.jks` in the zip is the signature: without it a later version cannot be installed over this one. Keep the zip private and safe.

## First things to test on the phone
1. Does it build. 2. Fill-up: keyboard, decimal point on the Samsung number pad, Save above the keyboard. 3. Bring the Hybrid Diag 2.8 zip: is the red card there. 4. Send a copy. 5. Connect (Hybrid Diag disconnected) and Check the car.

## Next
Drivvo import (needs his History screenshots or export), notifications for oil, N2, distance counter 01 31 after a test on the car.
