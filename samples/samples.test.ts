import { describe, expect, format, it, readFile, readdir } from "../compiler/test/expect";
import { runCli, runFile } from "../cli/cli";
import {
    createBundledModuleArtifacts,
    ensureRuntimeDependencies,
    resolveProjectForSource
} from "../cli/cliShared";
import { fileExists, isDirectory } from "../compiler/utils/fs";
import { runCommand, runCommandCapture } from "../cli/io";
import { resolve } from "node:path";

async function hookOutput(callback: () => Promise<void>) {
    const lines = [] as string[]
    const oldLog = console.log
    try {
        console.log = (...params: any[]) => {
            lines.push(format(...params))
        }
        await callback()
    } finally {
        console.log = oldLog
    }
    return lines.join("\n")
}

describe("samples test", async () => {
    const rootDir = import.meta.dirname
    const go = process.env["VEXA_GO"]
    const sharedSamples = JSON.parse(await readFile(new URL("../testFixtures/parity/samples.json", import.meta.url), "utf8")) as string[]
    for (const file of await readdir(rootDir)) {
        const rfile = `${rootDir}/${file}`
        const rexpected = `${rfile}/expected.txt`
        const rpackageJson = `${rfile}/package.json`
        const rnodeModules = `${rfile}/node_modules`

        if (!(await isDirectory(rfile))) continue
        if ((await fileExists(rpackageJson)) && !(await fileExists(rnodeModules))) {
            // pnpm install
            await runCommand("pnpm", ["install"], { cwd: rfile })
        }

        const testFiles = (await readdir(rfile)).filter((name) => name.endsWith(".test.vx"))
        if (testFiles.length > 0) {
            it(`sample ${file} runs VexaScript tests`, async () => {
                await runCli(["node", "vexa", "test", rfile])
            })
        }

        if (await fileExists(rexpected)) {
            it(`sample ${file}`, async () => {
                const expected = await readFile(rexpected, 'utf-8')
                const result = await hookOutput(async () => {
                    await runFile(`${rfile}/main.vx`, "conservative")
                })

                expect(result.trim()).toBe(expected.trim())
            })
        }

        if (go && sharedSamples.includes(file)) {
            it(`Go sample ${file}`, async () => {
                const expected = await readFile(rexpected, "utf8")
                const result = await runCommandCapture(resolve(go), ["run", `${rfile}/main.vx`])
                expect(result.code, result.stderr).toBe(0)
                expect(result.stderr).toBe("")
                expect(result.stdout.trim()).toBe(expected.trim())
            })
        }

        const project = await resolveProjectForSource(rfile)
        const entrypoint = project?.bundleEntrypoint
        if (!entrypoint) continue

        it(`sample ${file} bundles entrypoint`, async () => {
            await ensureRuntimeDependencies(entrypoint, project)

            const result = await createBundledModuleArtifacts(entrypoint, "optimized", project)

            expect(result.errors).toEqual([])
            expect(result.diagnostics).toEqual([])
            expect(result.code.length).toBeGreaterThan(0)
        })
    }
})
