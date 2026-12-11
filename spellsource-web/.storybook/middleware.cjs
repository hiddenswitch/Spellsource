// The Besprited WebAssembly worker needs isolation on the manager, preview and editor documents.
module.exports = function configureStorybook(app) {
  app.use((_request, response, next) => {
    response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    response.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
    next();
  });
};
