# Sensor test: reading, healthy reading, what to do (first plan, 25 December 2026, nothing built)

Owner's wish: a page that shows each sensor's reading beside the healthy reading, and says what to do.

## Owner's decision, 25 December 15:00 (wins over everything below)
No good / bad words on the Sensors page: only the reading and the normal range, he judges himself. So:
- One line per sensor: reading, normal range, and when that range counts ("80 to 100 when warm"). No verdict words, no colours for good or bad, no counting.
- No trusted range: "Normal range not known". The car's own tests: value and allowed range; "0, allowed 0 to 0" = "not run yet".
- What stays from the discussion: all 89 readings, live only while standing, sources for every range, the engine state on top (engine off, warm).
- What to do: on a tap per sensor, only as "if it is outside", cheap checks first.
- Not touched by this: the safety warnings of the app (leak, do not drive) stay as they are on every page. The Sensors page does not decide them.
- Also wanted: a Share button right on the result page of Full read (0.3).
- "More" moves to the top as an icon.
- 15:02, the owner: "Yes gather the team and start building." Karaji 0.3 is being built. It reads the values one by one (proven on his car); the faster combined pages wait for a full read with the engine running.

## Result of the discussion, 25 December 15:00 (CEO, CTO, critical thinker; nothing built)
The owner wants a complete app: every readable sensor on a tab "Sensors". All three say yes.
- **Content:** 89 values from the car (74 the app reads today, 15 new, all already answered by his car as read requests), 6 calculated lines, and the car's own tests. Raw pages of unknown meaning stay in the full read.
- **Place:** a fifth tab "Sensors" in the bottom bar; "More" becomes an icon at the top right (open: the owner's yes).
- **Words:** Normal now / Look at this / Not tested now / No limit known. No red (red stays for the leak warning), no total score. "Normal now" means: the value fits; it can still be a little wrong or slow. "Look at this" needs a second test or trip, a code, or the car's own FAIL.
- **Results in 0.3, only these:** the car's own tests (fuel vapour, catalyst, front oxygen sensor, rear oxygen sensor and its heater); wire open or short for coolant, intake, outside air; total fuel trim (warm, mean of 20 readings); leak monitor (never "Normal now"). Toyota's 2004 limits count only when confirmed for 2008. Everything else is a reading without a verdict.
- **"0, allowed 0 to 0" and "0 to 65535"** in the car's own tests mean not tested or no limit. 16 of 32 results in his last read are like that; right after clearing codes all 32 were, and the self-test page of both apps calls them PASS. To correct in 0.3 (new page) and in the next Hybrid Diag.
- **Live:** only while the car stands, stops during a recording, leak watch runs too. One round about 3.7 s one by one, about 1.5 s with the combined pages 21B6 to 21BA (calculated).
- **Why so few verdicts:** with simple limits 99 % of his trip samples would show at least one "bad" sensor (coolant 80 to 100 C: 73 % of samples). A coolant sensor 10 C too high would never be noticed.
- **Order:** proof on the car (10 minutes: full read with the engine running, stable connection, real time), then 0.3, then 0.4 cold test and verdicts from whole trips, then 0.5 guided warm test.
- **About his car (checked in the raw files):** leak monitor 25 of 299 usable readings low on the last trip, lowest 0.04 V (limit 3.6 V is ours, from forums). Three fuel vapour tests fail (CA -286, D5 -286, D7 -924, allowed from 0), fits P0441. Catalyst passes only just: 362 on 22 December, 388 on 23 December, lowest allowed 360: watch, no part. Block 4 about 0.07 V under the others: no fault.
- Picture with his real values: `Karaji_sensors_idea.png` (drawn by the CEO, not by the designer; the leak strip on top is not drawn).

## CEO's opinion
Good idea, and possible with the values the app already reads. Three rules decide whether it is useful or misleading:
1. A healthy range only counts under its condition (engine cold, warm idle, driving). Outside it the answer is "not tested now", never "bad".
2. A strange reading is a clue, not a broken sensor. First compare sensors with each other, then the cheap checks (plug, wiring, dirt, air leak), the part last. Never "replace the sensor" from one reading.
3. Every limit has a source: Toyota's data list, or his own car's earlier recordings (marked as such). No source: show the reading without a verdict.

## Toyota's normal values (2004 Prius manual RM1075U, preliminary release; Toyota calls them reference values)
MAF 3 to 7 g/s idling at 1,500 rpm. Coolant 80 to 100 C after warm-up. Intake air and ambient: equal to the outside air. Throttle closed 10 to 24 %, open 64 to 96 %. Ignition 7 to 15 degrees at idle in inspection mode. Short and long fuel trim 0 +/- 20 % (the app already reports from 10 %). Rear O2 0.1 to 0.9 V driving at 70 km/h. A/F sensor 2.8 to 3.8 V at idle (the app reads lambda, not this voltage: another limit is needed). Tank vapour pressure 0 kPa with the cap off. Open or shorted: coolant and intake -40 or 140 C, ambient -40 or 215 C, MAF about 0.0 or above 160 g/s.
To do: check against the 2008 manual; find sources for the hybrid sensors.

## His car, 12 recordings of 21 to 23 December (3,789 samples)
| Sensor | Reading | Healthy |
|---|---|---|
| Air flow, warm idle (about 1,200 rpm) | middle 5.7 g/s | 3 to 7 |
| Long fuel trim, warm | middle -2.3 % | within 20 |
| Ignition, warm idle | middle 14.5 | 7 to 15 |
| Throttle, mostly closed | middle 15.3 % | 10 to 24 |
| Rear oxygen, warm | 0.02 to 0.90 V, middle 0.66 | 0.1 to 0.9 at 70 km/h (not separated by speed yet) |
| Coldest start, 22 Dec 11:11 | coolant 14, intake 12, outside 10, battery 13, inverter 16 C | all close together |
| Coolant, warm | up to 87 C | 80 to 100 |
Lesson: the middle of ALL coolant samples is 73 C, below Toyota's 80, because trips are short and the engine stops often. A simple limit would call a good sensor bad. After reaching 80 C it fell below 70 C again in 3 of 6 trips; whether that is normal here (heater, engine off, 10 to 15 C outside) or the thermostat is not judged yet.

## All sensors this car gives (full read of 23 December, app 2.7.1)
- Engine: air flow, intake air, coolant, outside air, throttle, vehicle speed, engine speed, front A/F sensor, rear oxygen sensor, air pressure, fuel vapour pressure and purge command, 12 V at the engine computer. Exhaust temperatures 013C and 013E are probably calculated by the engine computer, not measured: check.
- Accelerator pedal: two sensors, 7E2 data numbers 2149 and 214A answer (raw 29 and 51 hex, pedal released). Not recorded in trips yet.
- Hybrid battery: 14 block voltages, internal resistance (calculated), current (battery and hybrid computer: two readings to compare), three battery temperatures, cooling air temperature, fan voltage, insulation value.
- Motors and inverter: temperature of MG1, MG2 and both inverters.
- The engine computer's own test results with Toyota's own limits (mode 06: 01, 02, 21, 3D, A0 to A5): front sensor, rear sensor, catalyst, fuel vapour, misfires. Best source for a verdict; the app reads them already in Self-tests.
- Only seen through codes, no live reading known: crankshaft, camshaft, knock sensor.
- No answer: brakes and wheel speed (7B0), dashboard (7C0), air conditioning (7C4), tires.
Of special interest: his stored codes P0441 and P0455 make the fuel vapour pressure sensor and purge valve good first candidates.

## Proposed parts
- A. From saved trips, nothing to do for him: air flow, trims, coolant warm-up, throttle, oxygen, ignition, voltages, battery block and temperature sensors against each other.
- B. Cold test: car stood overnight, switched ON, one minute: all temperature sensors must agree.
- C. Warm test: parked, engine idling, guided step by step.
Page: groups with a count (good, look at this, not tested), a sensor page with reading, healthy range as a bar, condition, what it means, what to do now, words for the mechanic.
Already there and to be reused, not doubled: Check the car, guided tests (12 V, fan, insulation, pump, load).
Not readable with this adapter: tire sensors, brake and wheel speed sensors.
Safety: a leak warning stays on top; no test asks him to drive under a warning; read only.

## Order
After 0.2 has run on his phone. Version 0.3: A and B first, C after that.
Team: Prius specialist (limits, conditions, what to do), data scientist (limits against his recordings, false alarms), designer, CTO, backend, frontend, QA (simulated bad sensors), critic, test user.
