export class Base {
  readonly name: string = "label";
}
export class Named extends Base {}
export class Other {
  readonly status: string = "other";
}
export type Entry = Named | Other;
export class Catalog {
  readonly entries: Entry[] = [new Named()];
}
