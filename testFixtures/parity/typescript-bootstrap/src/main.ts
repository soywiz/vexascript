import { Base } from "lib/base";

class Derived extends Base {
    override async value(): Promise<number> {
        const { count } = await import("lib/count");
        return count;
    }
}

async function main() {
    const instance = new Derived();
    console.log(await instance.value());
}

main();
