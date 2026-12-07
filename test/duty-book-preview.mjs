import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

// This server cannot read arbitrary paths, proxy API requests or perform writes.
const root = '/duty-book/';
const assets = new Map([
  ['', ['index.html', 'text/html']],
  ['book.css', ['book.css', 'text/css']],
  ['book.mjs', ['book.mjs', 'text/javascript']],
  ['model.mjs', ['model.mjs', 'text/javascript']],
  ...['mark.svg', 'town.svg', 'postcard.svg'].map(file => [file, [file, 'image/svg+xml']]),
]);

const server = createServer(async (request, response) => {
  const baseHeaders = {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { ...baseHeaders, Allow: 'GET, HEAD' }).end();
    return;
  }
  const path = request.url.split('?', 1)[0];
  if (path === '/' || path === '/duty-book') {
    response.writeHead(302, { ...baseHeaders, Location: root }).end();
    return;
  }
  const asset = path.startsWith(root) && assets.get(path.slice(root.length));
  if (!asset) {
    response.writeHead(404, baseHeaders).end();
    return;
  }
  const [file, mime] = asset;
  try {
    const body = await readFile(new URL(`../preview/duty-book/${file}`, import.meta.url));
    response.writeHead(200, { ...baseHeaders, 'Content-Type': `${mime}; charset=utf-8` }).end(request.method === 'HEAD' ? undefined : body);
  } catch (error) {
    console.error(error.message);
    response.writeHead(500, baseHeaders).end();
  }
});

const port = Number(process.env.DUTY_BOOK_PORT ?? 4188);
server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}${root}`));
