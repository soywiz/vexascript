exports.begin = function() {
  return { next() { return this }, wrap() { return { value: this } }, read() { return 7 }, convert(value) { return { value } } };
};
