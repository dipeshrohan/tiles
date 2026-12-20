T2.04 long run, private stack (edgecheck-*), SQLite source 20 rows/s x 3 signals (96,000 rows, 288,000 readings, 80 min).
Timeline (UTC, timeline.log): 07:42:27 start; 07:52:27 proxy down; 08:22:27 kill -9 agent (minute 30 of cut); 08:22:42 restart, network still down; 08:52:27 proxy up (cut = 3600 s); 09:02:27 writer done; 09:03:57 stop.
Result (compare.out): 288,000 written, 288,000 stored, exact (time,value) set and order, 0 duplicates, 0 gaps, on all three signals.
Buffer: waiting grew linearly 60/s to 216,162 at the end of the cut (see monitor.log), file 12.9 MB at the end of the cut (13.3 MB peak), dropped 0, rejected 0, problem empty; drained in under 3 min after restore.
