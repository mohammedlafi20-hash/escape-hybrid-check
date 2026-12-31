# Karaji 0.3, "Sensors" (26 December 2026)
Source: Karaji-source.zip (Android Studio project), commit 43e150b, versionCode 3, same key as 0.1 and 0.2, installs over them.
**Not built with Android and not tried on a phone or the real car yet.** Tested on a PC with a simulated car that answers with the owner's own recorded replies.

## New
- Tab "Sensors": about 89 readings, 6 calculated lines and the car's own 32 test results. Each line: reading, normal range, when the range counts. No good / bad (owner's decision). Tap a line: what it is, source of the range, steps if it is outside.
- "Normal" = Toyota, the car's own limit or physics. "Seen on your car" = lowest to highest in his recordings. No source: "Normal range not known".
- Live reading only while the car stands; about 4 to 5 seconds a round (simulated). Stops during a recording, after 10 minutes without READY, after 30 minutes, and when the page is left.
- "More" is an icon at the top of every main page.
- Full read has its own line in Car check and a button "Share this full read".
- Self-tests that never ran say "Not run yet", not PASS.
- Leak line always first, with the last trip that had low readings.

## Checks
QA: release yes. Critic: yes. 29 suites good, 0 bad. 285,270 decoded values equal an independent decoder. Update from 0.2 keeps costs, trips and notes (simulated).

## Found and corrected before release
Live page forgot the leak history; old numbers stayed under "Live" when the car went silent (now 2 s, worst case 12 s); last values of trips over about 13 minutes could mix two moments; steps that could be read as permission to drive; ranges rounded inward.

## Open, for 0.4
Shared full read still says "5 = no leak now" (engine file, change in the next Hybrid Diag too). "Workshop mode" is not a word for an owner. Coolant: no step for a warm engine with a low number. Block detail is long and does not name the highest and lowest block. Age of old values ("3 weeks ago"). Fuel check: the fuel cut rule cannot work on this car (about 1 % too much fuel). Combined pages 21B6 to 21BA for faster reading need a full read with the engine running.

## Owner's first test, parked
1. Backup: send a copy of the costs. Install over 0.2. Costs, trips and warning still there?
2. Sensors, Read live: do numbers come, how many seconds per round?
3. Engine running, outside: Full read, then "Share this full read".
