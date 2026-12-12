const label = "vexa";
const tag = {
    prefix: "tag:",
    show(parts: TemplateStringsArray, value: string): string {
        return this.prefix + parts.raw[0] + value + parts.raw[1];
    }
};

console.log(JSON.stringify(String.raw`a\n${String.raw`c\d`}\${escaped}`));
console.log(tag.show`[${label}]`);
