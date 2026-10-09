// When nothing of the screen is kept (no task screenshots, no window history, and that time
// doesn't count, attention.ts): while the pedal box is open (box.ts), while you're in a private
// thread ($shared/privacy), and while the screen is locked or the Mac asleep (there's nothing to
// take then). Each reason says when it starts and stops; it's held while any of them is.
export type HoldReason = "box" | "private" | "away";

export class Holds {
  private readonly on = new Set<HoldReason>();

  constructor(private readonly apply: (held: boolean) => void) {}

  set(reason: HoldReason, on: boolean): void {
    const was = this.on.size > 0;
    if (on) this.on.add(reason);
    else this.on.delete(reason);
    if (this.on.size > 0 !== was) this.apply(!was);
  }
}
