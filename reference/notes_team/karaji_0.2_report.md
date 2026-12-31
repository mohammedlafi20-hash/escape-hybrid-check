# Karaji 0.2 with Fuel check: built, checked, open points (25 December 2026)

Idea and first calculation: `team/fuel_check_plan.md`. Package `Karaji-source.zip` (SHA-256 starts 964a93f2), commit 7157993 in the team workspace (`karaji/v02/release`).
**Status: source delivered. Not built with Android Studio and never run on a phone.** Same package name and key as 0.1, version code 2: it installs over 0.1 and keeps the data. Hybrid Diag 2.8 was not changed.

## What it does
Costs > Fuel check puts the fuel the engine used (air flow and mixture of recorded trips) beside the fuel filled at every full tank, in km/L and litres.
- Litres = air flow x time / (14.7 x lambda) / 745 g/L; engine off = 0; fuel cut = 0. His 12 real recordings: 74.13 km, 5.19 L.
- A tank is compared when 90 to 110 % of its km were recorded. Pump and engine more than 20 to 25 % apart (litres under 0.80 or over 1.25): "Too far apart to compare", never counted.
- After 3 compared tanks: the usual difference (for example + 5 %) is added to the litres of trips and of "this tank so far". The app says that it does not know the reason.
- Up to 10 % more at the pump is called normal: the app misses the start of each drive.
- Money and the km/L in Costs come from the pump only, as before.
- Fill-up form: "Type litres" (from the pump display). The price per litre is asked about when it is more than 25 % from the last one.
- Trip report: "Engine used about 0.95 L".
- Also fixed from QA's list on 0.1: reconnect after a lost connection asks the engine unit first (D1), build guide, very large text in History, wrong-profile page, double finding on Home.

## Checks
- Critical thinker: first NO (a leak warning arriving while the page was open left "Record a trip" under "Do not drive"), after the fix YES.
- QA: 27 suites good, 132,420 comparisons with his own calculation, 2,063 screen checks, real zip, data of 0.1 opened with 0.2, about 1,800 random taps in the last round. Release YES.
- Test user (pictures): words changed, advice for the next tank added, litres larger.

## Known limits
- Only recorded trips count. An unrecorded trip lowers the share; nothing else is spoiled.
- The engine figure tends to come out low in litres (cold start before the adapter connects, warm petrol).
- Recordings of another car without VIN go into the same folder and would count.
- Whether the figure is right for this car shows only after some tanks.

## For the next version
Critic N1: a gap of 30 % gets weaker advice than 24 % (no "tell the mechanic"). N2: "Fill to the top" stands under a red "Do not drive". N3: a long descent with engine braking counts as "no fuel numbers". N4: a form left open over 30 minutes can make a wrong fill-up time look known. QA N1 to N3 (small). Drivvo import. Tire pressure: see `team/tire_pressure_plan.md`.
