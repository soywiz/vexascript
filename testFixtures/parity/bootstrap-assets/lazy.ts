import title from "./label.txt?text";
import { type Contract } from "./type-only.ts";

async function* labels(): AsyncGenerator<string> {
    yield title.trim();
}

export async function describe(): Promise<string> {
    for await (const label of labels()) {
        return label;
    }
    return "";
}
