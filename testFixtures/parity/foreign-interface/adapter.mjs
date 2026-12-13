globalThis.VexaFFI = {
  open(path, descriptors) {
    if (path === "missing.so") throw Error("missing");
    if (descriptors.Abs) console.log(path, descriptors.Abs.name, descriptors.wait.nonblocking);
    else console.log(path, descriptors.readPair.parameters[0]);
    return {
      symbols: {
        Abs: value => Math.abs(value),
        textLength: bytes => bytes.length,
        boolValue: enabled => enabled,
        readPair: bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(0, true),
        wait: async milliseconds => console.log("wait", milliseconds)
      }
    };
  }
};
