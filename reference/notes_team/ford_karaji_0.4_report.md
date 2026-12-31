# Ford Tool_Karaji 0.4: Mechanic mode (26 to 27 December 2026)

Asked by the owner: "Add mechanical mode to ford karaji app". Package: `FordToolKaraji-source.zip`; code changes since Ford Tool 1.3: `FordToolKaraji_from_1.3.patch` (both with the owner, not in this project).
**Not built with Android, not tried on a phone or a real car. No code has ever been cleared on a real Escape with it.**

## What it does
The clearing part of Ford Tool 1.3 was still in the code, switched off in 0.3. It is on again, under More (three dots).
- Locked until MECHANIC is typed, plus an optional PIN. Locks after 30 minutes, on disconnect and on closing the app. Red bar on every page while on.
- Clears the engine computer (7E0, service 04). Transaxle (7E1) behind its own switch (type TCM), experimental. Battery computer (745): not possible, no confirmed request known.
- Order: read codes, snapshot file, list of what is erased, type CLEAR, one request per unit, read again, audit log.
- Build switch: `Files.MECHANIC_ENABLED = false` makes an app that can never clear.

## Decisions
- A clear never removes a warning. "Do not drive" / "Garage now" stays until "It was repaired"; that question now also says that codes were cleared.
- If a warning cannot be saved on the phone, no clear is offered.
- After-repair check: never PASS while such a warning stands or while the car's self-tests are unfinished.
- The PIN can be removed in Settings without the old one: it only stops accidental use, and a forgotten PIN must not lock the owner out.

## Checks
QA and critic: both NO in round 1, both YES in round 2 (parked car). Their last small points were fixed after that and checked with their own test programs, not with a third round.
Main finds, all fixed: a dangerous code first seen during the clear was not remembered; green PASS right after clearing an unrepaired car; a late reply made an accepted clear look refused; codes could be erased that nobody had seen; any car without a VIN counted as a Ford; a clear cut off by closing the app counted as "never cleared".
Final: 96 checks and 89 screen checks, 0 failed; older Ford suites pass. QA ran 117 scenarios; never more than one request per confirmed clear.
Known, left: when a warning cannot be saved, only the refusal page says "Do not drive", not Home.

## On the real 2007 Escape
P0A1F, P1A0F, P1A10, P0AA7 were found by the mechanic. Do the full read and send it first; clear only after a hybrid garage has repaired it. Steps A to E in HOW_TO_BUILD.txt. To find out: does 7E0 accept 04 at key RUN or in READY, does it erase Ford's own list too, does 7E1 accept it.
