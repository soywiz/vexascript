import title from "./label.txt?text";
import { type Contract } from "./type-only.ts";

async function main() {
    const { describe } = await import("./lazy.ts");
    console.log(title.trim(), await describe());
}

main();
