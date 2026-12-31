import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

app.disable('x-powered-by');

const BLOCKED_PATHS = new Set([
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/metadata.json',
  '/LICENSE',
  '/README.md',
]);

app.use((req, res, next) => {
  const reqPath = req.path;
  if (
    BLOCKED_PATHS.has(reqPath) ||
    reqPath.startsWith('/node_modules') ||
    reqPath.startsWith('/tests') ||
    reqPath.startsWith('/.')
  ) {
    return res.status(404).end();
  }
  next();
});

app.use(
  express.static(__dirname, {
    index: 'index.html',
    dotfiles: 'ignore',
    setHeaders(res, filePath) {
      if (filePath.endsWith('.mjs')) {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      } else if (filePath.endsWith('.webmanifest')) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      } else if (filePath.endsWith('.geojson')) {
        res.setHeader('Content-Type', 'application/geo+json; charset=utf-8');
      }
    },
  }),
);

app.get('*', (req, res) => {
  if (path.extname(req.path)) {
    return res.status(404).end();
  }
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`TripTrail running at http://${HOST}:${PORT}`);
});
