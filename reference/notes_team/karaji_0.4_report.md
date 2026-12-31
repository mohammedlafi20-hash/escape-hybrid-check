# Karaji 0.4: Mechanic mode, clear fault codes (27 December 2026)
Source: Karaji-source.zip (Android Studio project), commit e1c614c, versionCode 4, same key, installs over 0.1 to 0.3 and keeps the data.
**Not built with Android and not tried on a phone or the real car yet.** Tested on a PC with a simulated car that gives the owner's saved replies.

Owner's order, 26 December 23:17: add Mechanic mode to Karaji. This replaces "Karaji is read only": Karaji only reads, except in Mechanic mode.

## How it works
Car check, last line "Mechanic mode: clear codes" (or "Clear codes..." on the Fault codes result). Type MECHANIC, choose the units (none ticked in advance), the app reads and saves the codes, type CLEAR. One request per unit, never repeated. Locks after 30 minutes, on disconnect and on closing; the Home key alone does not lock it.
The clearing code is the one of Hybrid Diag 2.8, unchanged. Also in it: battery fan test (refused while a leak is known), after-repair check, record of what was done.

## New against Hybrid Diag 2.8
- After a clear of the hybrid or battery unit the app reads on for 2.5 minutes. Reason: on 24 December the code came back after about 95 s (car ON, not READY), after the app had said "Cleared". The words are now "Erased, not repaired" or "It came back after ... seconds".
- **A clear never makes the leak warning milder.** Home, the strip, What's wrong and the text for the mechanic stay "Do not drive". (In 0.3 and Hybrid Diag it falls to "Check soon" after a clear.)
- "Repaired: forget" opens only after a clean read at least 24 hours after the clear, in a new start of the app.
- The confirm page shows the leak reading of that moment. "Full read first" is offered.
- Only for a recognised Prius; another car's VIN is refused, also when "Prius" was chosen by hand. Speed is read directly before each unit.
- Share data holds the record of clears and all snapshots from before a clear. Records of Hybrid Diag and Karaji are joined on import.

## Checks
Critic: NO once (What's wrong was milder than Home; a Ford could be cleared with a hand-chosen profile), then YES. QA found that the leak could be marked as repaired 13 seconds after a clear; fixed; then YES. 30 suites good; 13 Mechanic mode screen cases and 14,662 older screen checks, 0 fails.

## Open
Real phone and car. Whether the units accept the clear in every state (7E2 in ON is proven on 24 December with Hybrid Diag, 7E0 on 21 December). Whether 2.5 minutes are long enough (one event known). The brake unit 7B0 has never answered on his car. Clears made with Hybrid Diag are known to Karaji only after bringing the data. List of 0.3 for later is still open (words "workshop mode", coolant step, block detail).
