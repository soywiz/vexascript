exports.create = () => ({
  onRequest(handler) { return handler({ textDocument: { uri: "test" }, line: 2 }); },
});
