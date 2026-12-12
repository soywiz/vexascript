interface Options {
    format: string;
}
type Format = Options["format"];
type Key = keyof Options;
const value = async (type: Format): Promise<string> => type;
const isString = (item: string | undefined): item is string => item !== undefined;
function measure(items: readonly Format[]): number {
    let index = 0;
    do {
        index++;
    } while (index < items.length);
    return index;
}
console.log(measure(["text", "hex"]), isString("hex"));
