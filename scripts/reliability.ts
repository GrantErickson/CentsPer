export class Reliability {
  constructor(
    public make: string,
    public rating: number | undefined,
    public perYearCost: number | undefined
  ) {}
}

export class ReliabilityResult {
  constructor(
    public make: string,
    public rating: string,
    public perYearCost: string,
  ) {}
}
