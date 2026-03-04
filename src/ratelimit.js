export class TokenBucket {
  #ratePerMs;
  #capacity;
  #tokens;
  #lastRefill;

  constructor(requestsPerSecond) {
    this.#ratePerMs  = requestsPerSecond / 1000;
    this.#capacity   = Math.max(requestsPerSecond, 1);
    this.#tokens     = this.#capacity;
    this.#lastRefill = Date.now();
  }

  async acquire() {
    this.#refill();

    if (this.#tokens >= 1) {
      this.#tokens -= 1;
      return;
    }

    const waitMs = Math.ceil((1 - this.#tokens) / this.#ratePerMs);
    await sleep(waitMs);

    this.#refill();
    this.#tokens = Math.max(0, this.#tokens - 1);
  }

  #refill() {
    const now   = Date.now();
    const added = (now - this.#lastRefill) * this.#ratePerMs;
    this.#tokens     = Math.min(this.#capacity, this.#tokens + added);
    this.#lastRefill = now;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
