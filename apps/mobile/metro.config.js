const https = require('node:https');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// The Blocks SDK lazily imports Node modules for features the app does not use.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.startsWith('node:') && context.originModulePath.includes('@blocks-network')) {
    return { type: 'empty' };
  }
  return context.resolveRequest(context, moduleName, platform);
};

// Blocks does not accept requests from web pages, so in a browser they go through this development server.
const { enhanceMiddleware } = config.server;
config.server.enhanceMiddleware = (metro, server) => {
  const next = enhanceMiddleware ? enhanceMiddleware(metro, server) : metro;
  return (req, res, done) => {
    if (!req.url.startsWith('/api/v1/')) return next(req, res, done);
    const headers = { ...req.headers, host: 'app.blocks.ai' };
    for (const name of ['origin', 'referer', 'cookie', 'connection']) delete headers[name];
    const forward = https.request({ host: 'app.blocks.ai', path: req.url, method: req.method, headers }, (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    forward.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(forward);
  };
};

module.exports = config;
