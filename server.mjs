import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const SUBQ_BASE_URL = (process.env.SUBQ_BASE_URL || 'https://api.subq.ai/v1').replace(/\/+$/, '');
const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY_BYTES = 80 * 1024 * 1024; // 80 MiB for large 4M-context payloads & files

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.join(__dirname, '.env'));

function getApiKey() {
  return process.env.SUBQ_API_KEY || '';
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.pytest_cache',
  '.mypy_cache',
  '.idea',
  '.vscode',
  'coverage',
  '.turbo',
]);

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.mdx', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf',
  '.csv', '.tsv', '.xml', '.html', '.htm', '.css', '.scss', '.sass', '.less', '.svg',
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts',
  '.py', '.rb', '.php', '.java', '.kt', '.kts', '.scala', '.go', '.rs', '.c', '.h', '.cpp', '.hpp', '.cc', '.cs', '.swift',
  '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd', '.sql', '.graphql', '.gql', '.proto',
  '.dockerfile', '.gitignore', '.gitattributes', '.editorconfig', '.env.example',
  '.r', '.lua', '.dart', '.zig', '.nim', '.ex', '.exs', '.erl', '.clj', '.hs', '.ml', '.tex', '.log',
]);

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBody(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error(`Payload exceeds limit (${Math.round(maxBytes / 1024 / 1024)} MiB)`);
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    const err = new Error('Invalid JSON body');
    err.statusCode = 400;
    throw err;
  }
}

function isLikelyTextFile(filePath, buf) {
  const ext = path.extname(filePath).toLowerCase();
  const base = path.basename(filePath).toLowerCase();
  if (base === 'dockerfile' || base === 'makefile' || base === 'readme' || base === 'license') {
    return true;
  }
  if (TEXT_EXTENSIONS.has(ext)) return true;
  // Heuristic: check first 4KB for NUL bytes
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return false;
  }
  return true;
}

async function scanLocalDirectory(rootDir, options = {}) {
  const maxFiles = Math.min(Number(options.maxFiles || 500), 2000);
  const maxTotalBytes = Math.min(Number(options.maxTotalBytes || 20 * 1024 * 1024), 40 * 1024 * 1024);
  const maxFileBytes = Math.min(Number(options.maxFileBytes || 2 * 1024 * 1024), 10 * 1024 * 1024);

  const resolvedRoot = path.resolve(rootDir);
  const stat = await fsp.stat(resolvedRoot);
  const files = [];
  let totalBytes = 0;
  let skipped = 0;

  async function addFile(absPath, relPath) {
    if (files.length >= maxFiles || totalBytes >= maxTotalBytes) {
      skipped++;
      return;
    }
    const base = path.basename(absPath);
    if (base === '.env' || base.startsWith('.env.local') || base.endsWith('.key') || base.endsWith('.pem')) {
      skipped++;
      return;
    }
    const st = await fsp.stat(absPath);
    if (st.size > maxFileBytes || st.size === 0) {
      skipped++;
      return;
    }
    const buf = await fsp.readFile(absPath);
    if (!isLikelyTextFile(absPath, buf)) {
      skipped++;
      return;
    }
    if (totalBytes + buf.length > maxTotalBytes) {
      skipped++;
      return;
    }
    totalBytes += buf.length;
    files.push({
      path: relPath.replace(/\\/g, '/'),
      size: buf.length,
      content: buf.toString('utf8'),
    });
  }

  if (stat.isFile()) {
    await addFile(resolvedRoot, path.basename(resolvedRoot));
  } else if (stat.isDirectory()) {
    async function walk(dir) {
      if (files.length >= maxFiles || totalBytes >= maxTotalBytes) return;
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (files.length >= maxFiles || totalBytes >= maxTotalBytes) break;
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue;
          await walk(path.join(dir, entry.name));
        } else if (entry.isFile()) {
          const abs = path.join(dir, entry.name);
          const rel = path.relative(resolvedRoot, abs);
          await addFile(abs, rel);
        }
      }
    }
    await walk(resolvedRoot);
  }

  return {
    root: resolvedRoot,
    fileCount: files.length,
    totalBytes,
    skipped,
    files,
  };
}

async function handleApiModels(req, res) {
  const apiKey = getApiKey();
  if (!apiKey) {
    return sendJson(res, 500, { error: 'SUBQ_API_KEY is not configured in .env' });
  }
  const upstream = await fetch(`${SUBQ_BASE_URL}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const text = await upstream.text();
  res.writeHead(upstream.status, {
    'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

async function handleApiChat(req, res) {
  const apiKey = getApiKey();
  if (!apiKey) {
    return sendJson(res, 500, { error: 'SUBQ_API_KEY is not configured in .env' });
  }

  const payload = await readJson(req);
  const stream = payload.stream !== false;

  // SubQ Savant requires temperature to be omitted or 1
  if ('temperature' in payload && payload.temperature !== 1) {
    delete payload.temperature;
  }
  if (stream) {
    payload.stream = true;
    payload.stream_options = { ...(payload.stream_options || {}), include_usage: true };
  }

  const controller = new AbortController();
  req.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  let upstream;
  try {
    upstream = await fetch(`${SUBQ_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') return;
    return sendJson(res, 502, { error: `Failed to reach SubQ API: ${err.message}` });
  }

  if (!upstream.ok || !stream) {
    const bodyText = await upstream.text();
    res.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(bodyText);
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  try {
    const reader = upstream.body.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        res.write(Buffer.from(value));
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      res.write(`data: ${JSON.stringify({ error: { message: err.message } })}\n\n`);
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
}

async function handleApiFilesList(req, res) {
  const apiKey = getApiKey();
  if (!apiKey) {
    return sendJson(res, 500, { error: 'SUBQ_API_KEY is not configured in .env' });
  }
  const upstream = await fetch(`${SUBQ_BASE_URL}/files`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const text = await upstream.text();
  res.writeHead(upstream.status, {
    'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
  });
  res.end(text);
}

async function handleApiFilesUpload(req, res) {
  const apiKey = getApiKey();
  if (!apiKey) {
    return sendJson(res, 500, { error: 'SUBQ_API_KEY is not configured in .env' });
  }
  const { filename, mimeType, base64 } = await readJson(req);
  if (!filename || !base64) {
    return sendJson(res, 400, { error: 'filename and base64 are required' });
  }
  const cleanB64 = base64.includes(',') ? base64.split(',').pop() : base64;
  const bytes = Buffer.from(cleanB64, 'base64');
  const form = new FormData();
  form.append('purpose', 'assistants');
  form.append('file', new Blob([bytes], { type: mimeType || 'application/octet-stream' }), filename);

  const upstream = await fetch(`${SUBQ_BASE_URL}/files`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  const text = await upstream.text();
  if (!upstream.ok) {
    res.writeHead(upstream.status, {
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
    });
    res.end(text);
    return;
  }

  let fileObj = JSON.parse(text);
  // Poll briefly if file status is still "uploaded"
  if (fileObj?.id && fileObj.status && fileObj.status !== 'processed' && fileObj.status !== 'error') {
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const check = await fetch(`${SUBQ_BASE_URL}/files/${encodeURIComponent(fileObj.id)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (check.ok) {
        fileObj = await check.json();
        if (fileObj.status === 'processed' || fileObj.status === 'error') break;
      } else {
        break;
      }
    }
  }

  return sendJson(res, 200, fileObj);
}

async function handleApiFilesDelete(req, res, fileId) {
  const apiKey = getApiKey();
  if (!apiKey) {
    return sendJson(res, 500, { error: 'SUBQ_API_KEY is not configured in .env' });
  }
  const upstream = await fetch(`${SUBQ_BASE_URL}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const text = await upstream.text();
  res.writeHead(upstream.status, {
    'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
  });
  res.end(text);
}

async function handleLocalFolder(req, res) {
  const { dirPath, maxFiles, maxTotalBytes } = await readJson(req);
  if (!dirPath || typeof dirPath !== 'string') {
    return sendJson(res, 400, { error: 'dirPath is required' });
  }
  try {
    const result = await scanLocalDirectory(dirPath.trim(), { maxFiles, maxTotalBytes });
    return sendJson(res, 200, result);
  } catch (err) {
    return sendJson(res, 400, { error: `Failed to read path: ${err.message}` });
  }
}

async function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const stat = await fsp.stat(fullPath);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const content = await fsp.readFile(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        hasApiKey: Boolean(getApiKey()),
        baseUrl: SUBQ_BASE_URL,
        cwd: __dirname,
      });
    }
    if (req.method === 'GET' && pathname === '/api/models') {
      return await handleApiModels(req, res);
    }
    if (req.method === 'POST' && pathname === '/api/chat') {
      return await handleApiChat(req, res);
    }
    if (req.method === 'GET' && pathname === '/api/files') {
      return await handleApiFilesList(req, res);
    }
    if (req.method === 'POST' && pathname === '/api/files') {
      return await handleApiFilesUpload(req, res);
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/files/')) {
      const fileId = decodeURIComponent(pathname.slice('/api/files/'.length));
      return await handleApiFilesDelete(req, res, fileId);
    }
    if (req.method === 'POST' && pathname === '/api/local-folder') {
      return await handleLocalFolder(req, res);
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      return await serveStatic(req, res, pathname);
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('[server error]', err);
    if (!res.headersSent) {
      sendJson(res, err.statusCode || 500, { error: err.message || 'Internal server error' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  const keyStatus = getApiKey() ? 'loaded from .env' : 'MISSING (check .env)';
  console.log(`\n  SubQ 4M Playground running at http://${HOST}:${PORT}`);
  console.log(`  API Base: ${SUBQ_BASE_URL}`);
  console.log(`  SUBQ_API_KEY: ${keyStatus}\n`);
});
