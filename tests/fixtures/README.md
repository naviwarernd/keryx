# Test fixtures

`synthetic-screen-log.csv` is a **synthetic** screen play log written by hand for automated tests. Every identifier starts with `SYNTH-`.
It is not an export from any CMS, vendor or device, and it contains no real campaign, location or customer data.
The B9 acceptance item "actual sample with authorized data" is **not met** by this file. It is deferred to B8/B12 (a real vendor export, with permission).

Expected classification with the mapping used in the tests (booking window 2031-01-01 to 2031-01-08, clock set to 2031-01-07T12:00:00Z):

| Row | Event | Outcome |
| --- | --- | --- |
| 1 to 3 | SYNTH-EVT-0001 to 0003 | accepted |
| 4 | SYNTH-EVT-0004 | NON_COMPLETED_OUTCOME (skipped) |
| 5 | SYNTH-EVT-0005 | UNKNOWN_DEVICE |
| 6 | SYNTH-EVT-0006 | UNKNOWN_CAMPAIGN_OR_CREATIVE |
| 7 | SYNTH-EVT-0007 | OUT_OF_WINDOW |
| 8 | SYNTH-EVT-0008 | MALFORMED |
| 9 | SYNTH-EVT-0001 again | DUPLICATE |
| 10 | SYNTH-EVT-0010 | CLOCK_SKEW (starts one hour after the test clock) |
