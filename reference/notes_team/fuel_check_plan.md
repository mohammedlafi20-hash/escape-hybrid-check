# Fuel check: engine use against every full tank (proposal, 25 December 2026; built the same day in Karaji 0.2, see `team/karaji_0.2_report.md`, which wins where the two differ)

Owner's wish: a new screen that calculates the fuel use from the air and fuel mixture, to compare it with the use from every full tank.

## Checked on his own recordings (12 recordings, 21 to 23 December, version 2.7.1)
- Needed values are already in every recorded trip, about every 3 seconds: air flow (MAF), measured mixture (A/F sensor lambda), rpm, speed. No new request to the car.
- Formula: litres = sum of air flow x time / (14.7 x lambda) / 745 g per litre; engine off = 0.
- Result: 74.1 km, 5.19 L including standing with the engine on = **14.3 km/L**; only the trips with driving: about 14.8 to 14.9. Single trips 12.5 to 18.9 km/L (without the 1 km one).
- Mixture against "always 14.7": differs by about 1 %, because the mixture stays close to ideal (lambda 0.99 to 1.01).
- Reading every second value only: single trip up to about 6 % different, all trips together 0.4 %. So a whole tank is good, one short trip is rough.
- Not checked: against real litres. That is what this screen is for.

## Rules
1. Pump and engine figures always stand side by side, never added or averaged. Money and the km/L headline in Costs stay from the pump only.
2. Compare km/L, not raw litres. Litres "by the engine" for the whole tank = km between the fill-ups / engine km/L, marked "about".
3. Coverage = recorded km / odometer km between two full tanks. 90 % or more: compared. Less: shown as "61 % recorded, not compared". An unrecorded trip spoils nothing.
4. Partial fills in between: their litres count (same stretches as CostMath).
5. Correction factor pump / engine: only from 3 compared tanks on, from their sums, then used for "this tank so far" and for trips; the page says so and shows the factor.
6. A sudden change of the factor is worth a note (dirty air flow sensor, fuel loss, wrong litres), but no alarm until we have real tanks: one tank is not exact on this car.
7. The part before the adapter is connected is missing (cold start uses much fuel). Show it as part of why the engine figure can be low.
8. Read only, saved files only; never on a page with a leak warning above the warning; not in Share data.
9. Litres: the pump display is best. Without typed litres the app works them out from amount and price, then the comparison says "litres from the price".

## Work (Karaji 0.2; 0.1 stays as delivered until it has run on his phone)
CTO: contract, half a page. Backend: core/TripFuel (one trip file to litres and km, cached), core/FuelCheck (tanks, coverage, factor), tests with his real trips (74.1 km, 5.19 L) and invented tanks. Frontend: the page, a row in Costs, a line in the trip report. UI/UX: picture done, states: no trips, no full tanks, too little recorded, first two tanks. QA: own calculation of the real trips, odd files. Critic: can an estimate be mistaken for the pump figure?

## Limits to tell the owner
Works only for trips recorded with the app. Needs two full tanks with odometer for the first comparison, three compared tanks for the correction.
