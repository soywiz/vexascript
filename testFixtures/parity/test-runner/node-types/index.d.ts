declare module "node:test" {
  function test(name?: string, fn?: TestFn): Promise<void>;
  function test(fn?: TestFn): Promise<void>;
  namespace test {
    export { test };
  }
  namespace test {
    type TestFn = (context: TestContext) => void | Promise<void>;
    interface TestContext {}
  }
}
