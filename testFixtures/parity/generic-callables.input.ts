declare function ambientValue(): boolean;
declare abstract class Contract {
    abstract name(): string;
}

interface Named { name: string }
type Phase =
    | "first"
    | "last";

function pick<T extends Named>(items: T[], accepted: (item: T) => item is T): T {
    if (accepted(items[0]!)) {
        return items[0]!;
    }
    return items[1]!;
}

class Catalog {
    first<T extends Named>(items: T[]): T {
        return items[0]!;
    }
}

function* steps() {
    yield "ready";
}

const result = new Catalog().first([{ name: "result" }]);
console.log(result.name, [result][0]!.name, pick([result], (value): value is Named => Boolean(value)).name, steps().next().value);
