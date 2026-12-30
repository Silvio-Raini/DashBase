# Synthetic overlay GPS fixtures

Source: [generator](../../../scripts/make-overlay-gps-fixture.mjs).

Each clip is 12 seconds of flat shapes at 1280x720 with text burned into the
picture. None carries an embedded GPS track. The invented route starts at
48.1° N, 11.5° and moves 0.0001° per second on both axes.

- `overlay-coords.mp4`: one bottom line `045KM/H N:48.1000 E:11.5000`, speed
  cycling from 45 to 49 km/h, and a clock on the right.
- `overlay-stacked.mp4`: `48.10000 N` above `11.50000 W` in the top left corner.
- `overlay-unreadable.mp4`: the same text as `overlay-coords.mp4`, blurred
  beyond recognition.

They contain no real recording, person, vehicle, GPS or external source
material. The repository license applies. These clips check the server's
overlay reader; they are not an accuracy benchmark for dashcam footage.
