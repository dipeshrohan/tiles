# Load measurement (2027-01-02)

Measured, not estimated: the graphene sample plant's year loaded with `tiles-sample-plant load` through a local
API (one process) into TimescaleDB 2.30.2 on one 4-core machine with 15 GB of memory.

- Readings stored: 11,155,969. Whole load, plant model and tables included: 527 s, about 21,200 readings/s.
- On disk: 1,576 MB before compression (about 148 bytes a reading), 140 MB after compressing every chunk
  (about 13 bytes a reading).
- The generated `*.csv.gz` files: 43 MB, about 4 bytes a reading.
- The same year into three sites at once, with three API processes and three loaders: 33.5 million readings in
  1,639 s, about 20,400 a second together. Loading in parallel gained nothing on this machine.
