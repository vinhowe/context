// Time-sortable ids (ULID-shaped: 10 chars of ms timestamp + 16 random, Crockford base32).
// Within one millisecond the random part counts up, so ids made together sort in the order made.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const BASE = 32;
const TIME_CHARS = 10;
const RANDOM_CHARS = 16;

let lastTime = -1;
let lastRandom: number[] = [];

function encodeTime(ms: number): string {
  let t = ms;
  let out = "";
  for (let i = 0; i < TIME_CHARS; i++) {
    out = ALPHABET.charAt(t % BASE) + out;
    t = Math.floor(t / BASE);
  }
  return out;
}

function freshRandom(): number[] {
  const digits = [...crypto.getRandomValues(new Uint8Array(RANDOM_CHARS))].map((b) => b % BASE);
  digits[0] = (digits[0] ?? 0) % (BASE / 2); // headroom, so counting up within a millisecond can't wrap
  return digits;
}

/** The next value of a base-32 counter (most significant digit first). */
function increment(digits: number[]): number[] {
  const next = [...digits];
  for (let i = next.length - 1; i >= 0; i--) {
    const d = next[i] ?? 0;
    if (d < BASE - 1) {
      next[i] = d + 1;
      return next;
    }
    next[i] = 0;
  }
  return next;
}

export function newId(now = Date.now()): string {
  const random = now === lastTime ? increment(lastRandom) : freshRandom();
  lastTime = now;
  lastRandom = random;
  return encodeTime(now) + random.map((d) => ALPHABET.charAt(d)).join("");
}
