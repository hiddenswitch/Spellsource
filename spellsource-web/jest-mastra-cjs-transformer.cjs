module.exports = {
  process(sourceText, sourcePath) {
    if (sourcePath && sourcePath.includes("@jsquash/webp")) {
      return {
        code: sourceText
          .replace(/\bimport\.meta\.url\b/g, '"file:///static/wasm/"')
          .replace(/\bexport\s+default\s+Module\s*;?/g, "module.exports = { __esModule: true, default: Module };"),
      };
    }
    return {
      code: sourceText.replace(
        /\bimport\((['"]p-(?:map|retry)['"])\)/g,
        "Promise.resolve(require($1))"
      ),
    };
  },
};
