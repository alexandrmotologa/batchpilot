export interface AimdConfig {
  initialRatePerSec: number;
  minRatePerSec: number;
  maxRatePerSec: number;
  additiveIncrease: number;
  multiplicativeBeta: number;
  jitterRatio?: number;
}

export interface AimdSnapshot {
  currentRatePerSec: number;
  minRatePerSec: number;
  maxRatePerSec: number;
  totalRequests: number;
  total429Responses: number;
  backoffUntilMs: number;
}

/**
 * Token-bucket rate controller using Additive-Increase Multiplicative-Decrease (AIMD)
 * to recover smoothly from HTTP 429 Retry-After throttling on the synchronous fast-lane.
 */
export class AimdRateLimiter {
  private currentRatePerSec: number;
  private readonly minRatePerSec: number;
  private readonly maxRatePerSec: number;
  private readonly additiveIncrease: number;
  private readonly multiplicativeBeta: number;
  private readonly jitterRatio: number;

  private nextSlotAtMs = 0;
  private backoffUntilMs = 0;
  private totalRequests = 0;
  private total429Responses = 0;

  constructor(config: AimdConfig) {
    this.minRatePerSec = Math.max(0.1, config.minRatePerSec);
    this.maxRatePerSec = Math.max(this.minRatePerSec, config.maxRatePerSec);
    this.currentRatePerSec = Math.min(
      this.maxRatePerSec,
      Math.max(this.minRatePerSec, config.initialRatePerSec)
    );
    this.additiveIncrease = Math.max(0.05, config.additiveIncrease);
    this.multiplicativeBeta = Math.min(0.95, Math.max(0.1, config.multiplicativeBeta));
    this.jitterRatio = Math.min(0.5, Math.max(0, config.jitterRatio ?? 0.1));
  }

  getDelayBeforeDispatchMs(nowMs: number): number {
    const earliest = Math.max(this.nextSlotAtMs, this.backoffUntilMs);
    return Math.max(0, earliest - nowMs);
  }

  reserveSlot(nowMs: number): number {
    const startAt = Math.max(nowMs, this.nextSlotAtMs, this.backoffUntilMs);
    const intervalMs = 1000 / this.currentRatePerSec;
    this.nextSlotAtMs = startAt + intervalMs;
    this.totalRequests += 1;
    return startAt;
  }

  onSuccess(): void {
    this.currentRatePerSec = Math.min(
      this.maxRatePerSec,
      this.currentRatePerSec + this.additiveIncrease
    );
  }

  onRateLimit(retryAfterMs: number, nowMs: number, rngValue: number = 0.5): number {
    this.total429Responses += 1;
    this.currentRatePerSec = Math.max(
      this.minRatePerSec,
      this.currentRatePerSec * this.multiplicativeBeta
    );
    const boundedJitter = 1 + (rngValue * this.jitterRatio);
    const waitMs = Math.max(50, Math.round(retryAfterMs * boundedJitter));
    this.backoffUntilMs = Math.max(this.backoffUntilMs, nowMs + waitMs);
    this.nextSlotAtMs = Math.max(this.nextSlotAtMs, this.backoffUntilMs);
    return waitMs;
  }

  getSnapshot(): AimdSnapshot {
    return {
      currentRatePerSec: Number(this.currentRatePerSec.toFixed(3)),
      minRatePerSec: this.minRatePerSec,
      maxRatePerSec: this.maxRatePerSec,
      totalRequests: this.totalRequests,
      total429Responses: this.total429Responses,
      backoffUntilMs: this.backoffUntilMs,
    };
  }
}
