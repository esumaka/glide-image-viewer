/** A critically damped trajectory in seconds and progress units per second. */
export function createSpring(from: number, to: number, velocity: number) {
  const omega = 18;
  const aim = to + (to - from) * 0.012;
  const offset = from - aim;
  const coefficient = velocity + omega * offset;
  const value = (seconds: number) => ({
    position:
      aim + (offset + coefficient * seconds) * Math.exp(-omega * seconds),
    velocity:
      (velocity - omega * coefficient * seconds) * Math.exp(-omega * seconds),
  });
  const direction = Math.sign(to - from);
  let seconds = 0;
  if (direction || velocity) {
    for (seconds = 0.002; seconds < 3; seconds += 0.002) {
      const point = value(seconds);
      if (direction && (point.position - to) * direction >= 0) {
        let low = seconds - 0.002;
        let high = seconds;
        for (let index = 0; index < 32; index++) {
          const middle = (low + high) / 2;
          if ((value(middle).position - to) * direction >= 0) high = middle;
          else low = middle;
        }
        seconds = high;
        break;
      }
      if (
        !direction &&
        Math.abs(point.position - to) < 0.00001 &&
        Math.abs(point.velocity) < 0.0001
      )
        break;
    }
  }
  const duration = seconds * 1000;
  const sample = (milliseconds: number) =>
    milliseconds >= duration
      ? { position: to, velocity: 0 }
      : value(Math.max(0, milliseconds) / 1000);
  const points = [{ time: 0, position: from }];
  for (let time = 2; time < duration; time += 2)
    points.push({ time, position: sample(time).position });
  points.push({ time: duration, position: to });
  const low = Math.min(...points.map((point) => point.position));
  const high = Math.max(...points.map((point) => point.position));
  const range = high - low;
  const easing = range
    ? `linear(${points.map((point) => `${(point.position - low) / range} ${duration ? (point.time / duration) * 100 : 100}%`).join(", ")})`
    : "linear";
  return { duration, sample, low, high, easing };
}
export type Spring = ReturnType<typeof createSpring>;

/** The release rule shared by main-image swipes and drawer handles. */
export function chooseSwipe(delta: number, velocity: number) {
  if (
    Math.abs(delta) > 0.015 &&
    delta * velocity < 0 &&
    Math.abs(velocity) >= 0.2
  )
    return 0;
  if (Math.abs(velocity) >= 0.6) return Math.sign(velocity);
  return Math.abs(delta) >= 0.22 ? Math.sign(delta) : 0;
}
