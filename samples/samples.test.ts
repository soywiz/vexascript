import { assert, describe, expect, format, it, mkdtemp, readFile, readdir, rm, tmpdir } from "../vexa-ts/compiler/test/expect";
import { runCli, runFile } from "../vexa-ts/cli/cli";
import {
    createBundledModuleArtifacts,
    resolveProjectForSource
} from "../vexa-ts/cli/cliShared";
import { ensureRuntimeDependencies } from "../vexa-ts/cli/deps";
import { fileExists, isDirectory } from "../vexa-ts/compiler/utils/fs";
import { runCommand, runCommandCapture } from "../vexa-ts/cli/io";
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
            await ensureRuntimeDependencies(project)

            const result = await createBundledModuleArtifacts(entrypoint, "optimized", project)

            expect(result.errors).toEqual([])
            expect(result.diagnostics).toEqual([])
            expect(result.code.length).toBeGreaterThan(0)

            if (!["question-kingdom", "pixi", "threejs"].includes(file)) return
            expect(result.warnings).toEqual([])
            const unchecked = await createBundledModuleArtifacts(entrypoint, "optimized", project, {}, { typeCheck: false })
            expect(unchecked.errors).toEqual([])
            assert.ok(unchecked.code === result.code, `${file} changed JavaScript with --transpile-only`)

            if (!go) return
            const dir = await mkdtemp(resolve(tmpdir(), "vexa-browser-"))
            try {
                for (const typeCheck of [true, false]) {
                    const mode = typeCheck ? "checked" : "transpile-only"
                    const output = resolve(dir, mode + ".mjs")
                    const args = ["bundle", entrypoint, "--platform", "browser", "--out", output]
                    if (!typeCheck) args.push("--transpile-only")
                    const native = await runCommandCapture(resolve(go), args)
                    expect(native.code, native.stderr).toBe(0)
                    const warnings = typeCheck ? result.warnings : unchecked.warnings
                    expect(native.stderr).toBe(warnings.map(warning => `warning: ${warning}\n`).join(""))
                    assert.ok(await readFile(output, "utf8") === result.code, `${file} differs in Go (${mode})`)
                }
            } finally {
                await rm(dir, { recursive: true, force: true })
            }
        })
    }
})
