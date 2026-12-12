interface Flags { readonly?: boolean }

type Names = { base: string; extra: string };
type Mutable<T> = { -readonly [Key in keyof T]-?: T[Key] };
const labels = { base: "base", extra: "extra" } satisfies Mutable<Names>;

abstract class Base<T> {
    declare cache: T;
    optional?: T;
    definite!: T;
    abstract value(): T;
    constructor(public sync?: boolean) {
        if (sync) {
            this.optional = undefined;
        }
    }
}

class Derived extends Base<string> {
    override value(): string {
        return labels.base;
    }
}

function label(mode: number): string {
    let result = "";
    switch (mode) {
        case 0:
        case 1:
            result = new Derived().value();
            break;
        default:
            result = labels.extra;
    }
    return result;
}

console.log(label(0), label(2));
