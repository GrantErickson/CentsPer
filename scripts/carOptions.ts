//import { Buffer } from "buffer";
import { parse } from "csv-parse/sync";
import { ReliabilityResult, Reliability } from "./reliability";
import { Format } from "./format";
import { reactive } from "vue";

const firstModelYear = 1992;
const lastModelYear = 2027;

export class CarOptions {
  private static carData: Map<number, string[][]> = new Map();
  private static reliabilityData: Reliability[] = [];

  private _maxMiles: number;
  private _milesPerYear: number;
  public _showGraphCumulative: boolean;

  public isLoading: boolean = true;

  public constructor() {
    this._maxMiles = Number(localStorage.getItem("maxMiles") || 200000);
    this._milesPerYear = Number(localStorage.getItem("milesPerYear") || 15000);
    this._showGraphCumulative =
      localStorage.getItem("showGraphCumulative") === "true";
  }

  public get maxMiles(): number {
    return this._maxMiles;
  }
  public set maxMiles(value: number) {
    this._maxMiles = Number(value);
    localStorage.setItem("maxMiles", this._maxMiles.toString());
  }

  public get milesPerYear(): number {
    return this._milesPerYear;
  }
  public set milesPerYear(value: number) {
    this._milesPerYear = Number(value);
    localStorage.setItem("milesPerYear", this._milesPerYear.toString());
  }

  public get showGraphCumulative(): boolean {
    return this._showGraphCumulative;
  }
  public set showGraphCumulative(value: boolean) {
    this._showGraphCumulative = value;
    localStorage.setItem(
      "showGraphCumulative",
      this._showGraphCumulative.toString()
    );
  }

  // Model years with a file in public/cars, newest first.
  // tools/update-vehicle-data.mjs reminds you to raise lastModelYear when it adds a year.
  public readonly years: number[] = Array.from(
    { length: lastModelYear - firstModelYear + 1 },
    (_, i) => lastModelYear - i
  );

  public readonly colors: string[] = [
    "",
    "Red",
    "Blue",
    "Light-Blue",
    "Cyan",
    "Teal",
    "Green",
    "Light-Green",
    "Lime",
    "Black",
    "White",
    "Silver",
    "Gray",
    "Blue-Gray",
    "Brown",
    "Yellow",
    "Amber",
    "Orange",
    "Deep-Orange",
    "Purple",
    "Pink",
    "Indigo",
  ].sort((a, b) => a.localeCompare(b));

  public async loadReliabilityData(): Promise<void> {
    CarOptions.reliabilityData = [];
    const response = await fetch(`/reliability.csv`);
    const csv = await response.text();
    var data = parse(csv);
    data.splice(0, 1); // remove the header row
    // A blank value means Consumer Reports did not publish one for that make.
    const optionalNumber = (value: string) =>
      value?.trim() ? Number(value) : undefined;
    for (let row of data) {
      var reliability = new Reliability(
        row[0],
        optionalNumber(row[1]),
        optionalNumber(row[2])
      );
      CarOptions.reliabilityData.push(reliability);
    }
    this.isLoading = false;
  }

  public getReliability(make: string) {
    if (make) {
      var reliability = CarOptions.reliabilityData.find(
        (item) => item.make.toLowerCase() === make.toLocaleLowerCase()
      );
      if (reliability) {
        const { rating, perYearCost } = reliability;
        return new ReliabilityResult(
          make,
          rating === undefined ? "Unknown" : Format.number(rating) + "/100",
          perYearCost === undefined ? "Unknown" : Format.currency(perYearCost)
        );
      }
    }
    return new ReliabilityResult(make, "Unknown", "Unknown");
  }

  public async getCarData(year: number): Promise<string[][]> {
    if (year < firstModelYear || year > lastModelYear) return [];
    if (CarOptions.carData.has(year)) {
      return CarOptions.carData.get(year)!;
    }
    const response = await fetch(`/cars/${year}.csv`);
    const csv = await response.text();
    var data = parse(csv);
    data.splice(0, 1); // remove the header row
    CarOptions.carData.set(year, data);
    return data;
  }

  public async makes(year: number): Promise<string[]> {
    const data = await this.getCarData(year);
    const unique: string[] = [
      ...new Set<string>(data.map((item: string[]) => item[1] as string)),
    ];
    return unique;
  }

  public async models(year: number, make: string): Promise<string[]> {
    const data = await this.getCarData(year);
    const models = data
      .filter((item: string[]) => item[1] === make)
      .map((item: string[]) => item[2] as string);
    return models;
  }

  public async styles(
    year: number,
    make: string,
    model: string
  ): Promise<string[]> {
    const data = await this.getCarData(year);
    const models = data
      .filter((item: string[]) => item[1] === make && item[2] === model)
      .map((item: string[]) => item[3] as string);
    if (models.length === 1 && models[0]) {
      return JSON.parse(models[0]) as string[];
    }
    if (year && make && model) return ["Standard"];
    return [];
  }
}

export const carOptions = reactive(new CarOptions());
