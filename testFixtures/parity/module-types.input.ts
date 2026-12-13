import title from "fixture-virtual";

type SourceType = import("unused-types").Named<{ ready: boolean }>;
type Schema = typeof import("unused-types").schema;
interface Provider { <T extends object>(value: T): T; (): string; }
type FileSystem = { stat(name: string): Promise<{ isFile(): boolean; isDirectory(): boolean }> };

const namespace = "scope";
function* names() {
    yield namespace;
}
function* allNames() {
    yield* names();
}
const isFile = import.meta.url.startsWith("file:");
console.log(title, allNames().next().value, isFile);
