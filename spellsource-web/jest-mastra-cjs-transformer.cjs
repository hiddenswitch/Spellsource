module.exports = {
  process(sourceText) {
    return {
      code: sourceText.replace(
        /\bimport\((['"]p-(?:map|retry)['"])\)/g,
        "Promise.resolve(require($1))"
      ),
    };
  },
};
