// Accumulate each interval exactly once, even across a silent interval that
// straddles multiple heartbeats. Retain fractional seconds between reports.
export class Playtime {
  constructor(now) {
    this.active = this.checked = now;
    this.unsent = 0;
  }
  advance(now) {
    const end = Math.min(now, this.active + 60000);
    this.unsent += Math.max(0, end - this.checked);
    this.checked = Math.max(this.checked, now);
  }
  touch(now) {
    this.advance(now);
    this.active = now;
  }
  take(now) {
    this.advance(now);
    const seconds = Math.floor(this.unsent / 1000);
    this.unsent -= seconds * 1000;
    return seconds;
  }
}
