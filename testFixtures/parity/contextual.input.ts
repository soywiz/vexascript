const text = "sample";
let async = false;
async = true;
const match = /s/.exec(text);
console.log(match?.[0], async);
