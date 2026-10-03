// Time-sortable ids (ULID-shaped: 10 chars of ms timestamp + 16 random, Crockford base32).
// Within one millisecond the random part counts up, so ids made together sort in the order made.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

let lastTime = -1;
let lastRand: number[] = [];

export function newId(now = Date.now()): string {
  let t = now;
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let rand: number[];
  if (now === lastTime) {
    rand = [...lastRand];
    for (let i = rand.length - 1; i >= 0; i--) {
      if (rand[i]! < 31) {
        rand[i]!++;
        break;
      }
      rand[i] = 0;
    }
  } else {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    rand = [...bytes].map((b) => b % 32);
    rand[0] = rand[0]! % 16; // headroom, so counting up within a millisecond can't wrap
  }
  lastTime = now;
  lastRand = rand;
  return time + rand.map((d) => ALPHABET[d]).join("");
}
